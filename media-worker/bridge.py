"""Media-only Daily ⇄ LiveKit participant. No speech model, recording or disk media.

JSON lines on stdin: start (one), enable (after FaceTime bridge_ready), stop.
JSON lines on stdout: ready, enabled, ended, error (fixed reason codes only).
The process owns neither provider's room lifecycle; the durable parent does.
"""
import asyncio
import contextlib
import json
import logging
import signal
import sys
import time
from collections import deque
from threading import Lock

from daily import Daily, CallClient, EventHandler, LogLevel
from livekit import rtc


def emit(kind):
    print(json.dumps({"type": kind}), flush=True)


class LatestFrames:
    """Bound callback-thread memory; discard old media rather than add latency."""
    def __init__(self, capacity):
        self.items = deque(maxlen=capacity)
        self.lock = Lock()

    def put(self, item):
        with self.lock:
            self.items.append(item)

    def take(self):
        with self.lock:
            return self.items.popleft() if self.items else None

    def clear(self):
        with self.lock:
            self.items.clear()


class DailyEvents(EventHandler):
    def __init__(self, owner):
        self.owner = owner

    def on_participant_joined(self, participant):
        self.owner.dispatch(self.owner.daily_participant, participant)

    def on_participant_updated(self, participant):
        self.owner.dispatch(self.owner.daily_participant, participant)

    def on_participant_left(self, participant, reason):
        self.owner.dispatch(self.owner.daily_left, participant)

    def on_call_state_updated(self, state):
        if state == "left":
            self.owner.dispatch(self.owner.stopped.set)

    def on_error(self, message):
        self.owner.dispatch(self.owner.fail)


class Bridge:
    def __init__(self, config):
        self.config = config
        self.loop = asyncio.get_running_loop()
        self.stopped = asyncio.Event()
        self.enabled = False
        self.failed = False
        self.closing = False
        self.pal_id = None
        self.tasks = set()
        self.stream_tasks = {}
        self.audio = LatestFrames(5)  # 100 ms, never a growing speech backlog.
        self.video = LatestFrames(1)
        self.room = rtc.Room()
        self.audio_source = rtc.AudioSource(48000, 1, queue_size_ms=60)
        self.video_source = rtc.VideoSource(640, 480)
        self.microphone = Daily.create_microphone_device("caller-microphone", sample_rate=48000, channels=1, non_blocking=True)
        self.camera = None
        self.camera_enabled = False
        self.video_muted = False
        self.camera_generation = 0
        self.client = CallClient(event_handler=DailyEvents(self))
        self.room.on("track_published", self.track_published)
        self.room.on("track_subscribed", self.track_subscribed)
        self.room.on("track_unsubscribed", self.track_unsubscribed)
        self.room.on("track_muted", self.track_muted)
        self.room.on("track_unmuted", self.track_unmuted)
        self.room.on("participant_disconnected", self.participant_disconnected)
        self.room.on("disconnected", lambda *_: self.stopped.set())

    def dispatch(self, callback, *args):
        if not self.closing:
            with contextlib.suppress(RuntimeError):
                self.loop.call_soon_threadsafe(callback, *args)

    def task(self, coroutine):
        task = self.loop.create_task(coroutine)
        self.tasks.add(task)
        def done(finished):
            self.tasks.discard(finished)
            if not finished.cancelled() and finished.exception() is not None:
                self.fail()
        task.add_done_callback(done)
        return task

    def fail(self):
        if not self.closing:
            self.failed = True
            self.stopped.set()

    async def start(self):
        await self.room.connect(self.config["livekitUrl"], self.config["agentToken"],
                                rtc.RoomOptions(auto_subscribe=False, connect_timeout=10))
        if self.room.local_participant.identity != self.config["agentIdentity"]:
            raise RuntimeError("identity_mismatch")
        audio_track = rtc.LocalAudioTrack.create_audio_track("pal-audio", self.audio_source)
        video_track = rtc.LocalVideoTrack.create_video_track("pal-video", self.video_source)
        await self.room.local_participant.publish_track(audio_track, rtc.TrackPublishOptions(source=rtc.TrackSource.SOURCE_MICROPHONE))
        await self.room.local_participant.publish_track(video_track, rtc.TrackPublishOptions(source=rtc.TrackSource.SOURCE_CAMERA))
        for participant in self.room.remote_participants.values():
            for publication in participant.track_publications.values():
                self.track_published(publication, participant)
        self.task(self.return_audio())
        self.task(self.return_video())
        self.task(self.expire())
        emit("ready")

    async def expire(self):
        await asyncio.sleep(max(0, self.config["expiresAt"] / 1000 - time.time()))
        self.stopped.set()

    async def enable(self):
        if self.enabled or self.closing:
            return
        # No Daily participant exists before Chert's actual bridge-ready signal.
        joined = self.loop.create_future()
        def completed(data, error):
            def deliver():
                if joined.done():
                    return
                if error:
                    joined.set_exception(RuntimeError("daily_join_failed"))
                else:
                    joined.set_result(data)
            self.dispatch(deliver)
        self.client.update_subscription_profiles({"base": {
            "camera": "unsubscribed", "microphone": "unsubscribed",
            "screenVideo": "unsubscribed", "screenAudio": "unsubscribed",
        }})
        self.client.join(self.config["conversationUrl"], meeting_token=self.config["meetingToken"], client_settings={
            "inputs": {
                "microphone": {"isEnabled": True, "settings": {"deviceId": "caller-microphone"}},
                "camera": {"isEnabled": False},
            },
            "publishing": {"microphone": {"isPublishing": True}, "camera": {"isPublishing": True}},
        }, completion=completed)
        await asyncio.wait_for(joined, timeout=12)
        self.enabled = True
        # Read the current roster after joining. Do not depend on join-event
        # replay or an optional/stale participants snapshot in the completion.
        for participant in self.client.participants().values():
            self.daily_participant(participant)
        emit("enabled")

    def daily_participant(self, participant):
        if self.closing or participant.get("info", {}).get("isLocal") is not False:
            return
        participant_id = participant.get("id")
        if not participant_id:
            self.fail()
            return
        if self.pal_id and self.pal_id != participant_id:
            # Private room is created with max_participants=2: only PAL and us.
            # Never guess among several remote publishers or mix their audio.
            self.fail()
            return
        if self.pal_id:
            return
        self.pal_id = participant_id
        self.client.set_audio_renderer(participant_id, self.receive_audio, sample_rate=48000, callback_interval_ms=20)
        self.client.set_video_renderer(participant_id, self.receive_video, color_format="RGBA")
        self.client.update_subscriptions({participant_id: {"media": {"microphone": "subscribed", "camera": "subscribed"}}})

    def daily_left(self, participant):
        if participant.get("id") == self.pal_id:
            self.stopped.set()

    def receive_audio(self, participant_id, data, source):
        if self.closing or participant_id != self.pal_id or source != "microphone":
            return
        if data.sample_rate != 48000 or data.bits_per_sample != 16 or data.num_channels not in (1, 2):
            self.dispatch(self.fail)
            return
        # Daily may return stereo. Preserve a single PCM channel for mono Chert.
        frames = bytes(data.audio_frames)
        if data.num_channels == 2:
            import array
            samples = array.array("h", frames)
            frames = array.array("h", samples[::2]).tobytes()
        self.audio.put(frames)

    def receive_video(self, participant_id, frame, source):
        if self.closing or participant_id != self.pal_id or source != "camera":
            return
        if not 0 < frame.width <= 3840 or not 0 < frame.height <= 2160:
            self.dispatch(self.fail)
            return
        self.video.put((frame.width, frame.height, bytes(frame.buffer)))

    async def return_audio(self):
        # Publish silence while awaiting PAL media so Chert can complete its
        # audio-ready gate. This is transport silence, never generated speech.
        next_frame_at = time.monotonic()
        while not self.stopped.is_set():
            pcm = self.audio.take()
            if pcm is None:
                pcm = bytes(960 * 2)
            await self.audio_source.capture_frame(rtc.AudioFrame(pcm, 48000, 1, len(pcm) // 2))
            # capture_frame applies queue backpressure. Only sleep for the
            # remainder of this frame's duration, never another full 20 ms.
            next_frame_at += len(pcm) / (48000 * 2)
            now = time.monotonic()
            delay = max(0, next_frame_at - now)
            if delay == 0:
                next_frame_at = now  # Do not burst stale frames after a stall.
            await asyncio.sleep(delay)

    async def return_video(self):
        while not self.stopped.is_set():
            frame = self.video.take()
            if frame is not None:
                width, height, data = frame
                self.video_source.capture_frame(rtc.VideoFrame(width, height, rtc.VideoBufferType.RGBA, data))
            await asyncio.sleep(0.01)

    def track_published(self, publication, participant):
        if participant.identity == self.config["bridgeIdentity"] and publication.kind in (rtc.TrackKind.KIND_AUDIO, rtc.TrackKind.KIND_VIDEO):
            publication.set_subscribed(True)

    def track_subscribed(self, track, publication, participant):
        if participant.identity != self.config["bridgeIdentity"]:
            publication.set_subscribed(False)
            return
        # At most one track per media kind; a republish retires its old reader.
        previous = self.stream_tasks.pop(track.kind, None)
        if previous:
            previous[1].cancel()
        if track.kind == rtc.TrackKind.KIND_VIDEO:
            self.video_muted = publication.muted
        coroutine = self.caller_audio(track) if track.kind == rtc.TrackKind.KIND_AUDIO else self.caller_video(track)
        self.stream_tasks[track.kind] = (publication.sid, self.task(coroutine))

    def track_unsubscribed(self, track, publication, participant):
        if participant.identity != self.config["bridgeIdentity"]:
            return
        previous = self.stream_tasks.get(track.kind)
        if previous and previous[0] == publication.sid:
            previous[1].cancel()
            del self.stream_tasks[track.kind]
            if track.kind == rtc.TrackKind.KIND_VIDEO:
                self.mute_camera()

    def track_muted(self, publication, participant):
        if participant.identity == self.config["bridgeIdentity"] and publication.kind == rtc.TrackKind.KIND_VIDEO:
            self.video_muted = True
            self.mute_camera()

    def track_unmuted(self, publication, participant):
        if participant.identity == self.config["bridgeIdentity"] and publication.kind == rtc.TrackKind.KIND_VIDEO:
            self.video_muted = False

    def mute_camera(self):
        if self.camera_enabled:
            self.camera_enabled = False
            self.client.update_inputs({"camera": {"isEnabled": False}})

    def participant_disconnected(self, participant):
        if participant.identity == self.config["bridgeIdentity"]:
            self.stopped.set()

    async def caller_audio(self, track):
        stream = rtc.AudioStream(track, sample_rate=48000, num_channels=1, frame_size_ms=20, capacity=5)
        try:
            async for event in stream:
                if self.enabled and not self.closing:
                    # Await the nonblocking SDK completion: no unbounded native queue.
                    written = self.loop.create_future()
                    def complete(_count):
                        def resolve():
                            if not written.done():
                                written.set_result(None)
                        self.dispatch(resolve)
                    self.microphone.write_frames(bytes(event.frame.data), completion=complete)
                    await asyncio.wait_for(written, timeout=1)
        finally:
            await stream.aclose()

    async def caller_video(self, track):
        stream = rtc.VideoStream(track, format=rtc.VideoBufferType.RGBA, capacity=1)
        try:
            async for event in stream:
                if not self.enabled or self.closing or self.video_muted:
                    continue
                frame = event.frame
                if not 0 < frame.width <= 3840 or not 0 < frame.height <= 2160:
                    raise RuntimeError("video_dimensions_invalid")
                if self.camera is None or self.camera.width != frame.width or self.camera.height != frame.height:
                    self.camera_generation += 1
                    self.camera = Daily.create_camera_device(f"caller-camera-{self.camera_generation}", frame.width, frame.height, color_format="RGBA")
                    self.camera_enabled = False
                if not self.camera_enabled:
                    self.client.update_inputs({"camera": {"isEnabled": True, "settings": {"deviceId": self.camera.name}}})
                    self.camera_enabled = True
                self.camera.write_frame(bytes(frame.data))
        finally:
            await stream.aclose()
            if not self.closing:
                self.mute_camera()

    async def close(self):
        if self.closing:
            return
        self.closing = True
        self.stopped.set()
        for task in tuple(self.tasks):
            task.cancel()
        await asyncio.gather(*self.tasks, return_exceptions=True)
        self.audio.clear()
        self.video.clear()
        self.audio_source.clear_queue()
        with contextlib.suppress(Exception):
            self.client.leave()
        with contextlib.suppress(Exception):
            await self.room.disconnect()
        self.client.release()
        await self.audio_source.aclose()
        await self.video_source.aclose()


async def main():
    reader = asyncio.StreamReader(limit=64 * 1024)
    protocol = asyncio.StreamReaderProtocol(reader)
    await asyncio.get_running_loop().connect_read_pipe(lambda: protocol, sys.stdin)
    config = json.loads(await reader.readline())
    if config.get("type") != "start":
        raise RuntimeError("missing_start")
    bridge = Bridge(config)
    for sig in (signal.SIGTERM, signal.SIGINT):
        asyncio.get_running_loop().add_signal_handler(sig, bridge.stopped.set)
    try:
        await bridge.start()
        async def commands():
            async for line in reader:
                command = json.loads(line)
                if command.get("type") == "enable":
                    await bridge.enable()
                elif command.get("type") == "stop":
                    return
                else:
                    raise RuntimeError("invalid_command")
        command_task = bridge.task(commands())
        command_task.add_done_callback(lambda _: bridge.stopped.set())
        await bridge.stopped.wait()
    finally:
        await bridge.close()
    if bridge.failed:
        emit("error")
    emit("ended")


if __name__ == "__main__":
    logging.disable(logging.CRITICAL)
    try:
        Daily.init(log_level=LogLevel.Off)
        asyncio.run(main())
    except BaseException:
        # Provider exceptions can embed URLs/tokens: never serialize them.
        emit("error")
        sys.exit(1)
