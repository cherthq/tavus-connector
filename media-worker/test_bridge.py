"""Offline behavior tests. SDK classes are patched; no provider room is opened."""
import asyncio
import types
import unittest
from unittest.mock import AsyncMock, MagicMock, patch

import bridge


class BridgeTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.patches = [patch.object(bridge.rtc, 'Room'), patch.object(bridge.rtc, 'AudioSource'),
                        patch.object(bridge.rtc, 'VideoSource'), patch.object(bridge, 'Daily'), patch.object(bridge, 'CallClient')]
        for item in self.patches:
            item.start()
        self.worker = bridge.Bridge({'bridgeIdentity': 'caller', 'agentIdentity': 'pal-relay',
                                    'conversationUrl': 'https://private.daily.co/room', 'meetingToken': 'secret'})
        self.worker.room.disconnect = AsyncMock()
        self.worker.audio_source.aclose = AsyncMock()
        self.worker.video_source.aclose = AsyncMock()
        self.worker.client.participants.return_value = {}

    async def asyncTearDown(self):
        await self.worker.close()
        for item in self.patches:
            item.stop()

    async def test_daily_join_is_explicit_and_waits_for_completion(self):
        client = self.worker.client
        client.join.assert_not_called()
        def join(*args, **kwargs):
            kwargs['completion']({'participants': {}}, None)
        client.join.side_effect = join
        with patch.object(bridge, 'emit') as emit:
            await self.worker.enable()
            await self.worker.enable()
        client.join.assert_called_once()
        self.assertTrue(self.worker.enabled)
        emit.assert_called_once_with('enabled')

    async def test_existing_pal_is_found_without_join_events_or_completion_roster(self):
        client = self.worker.client
        client.join.side_effect = lambda *args, **kwargs: kwargs['completion']({'meetingSession': {'id': 'meeting'}}, None)
        client.participants.return_value = {
            'local': {'id': 'self', 'info': {'isLocal': True}},
            'existing-pal': {'id': 'existing-pal', 'info': {'isLocal': False}},
        }
        with patch.object(bridge, 'emit'):
            await self.worker.enable()
        self.assertEqual(self.worker.pal_id, 'existing-pal')
        client.set_audio_renderer.assert_called_once()
        client.set_video_renderer.assert_called_once()

    async def test_audio_pacing_subtracts_capture_backpressure(self):
        for capture_seconds in (0.005, 0.020, 0.035):
            self.worker.stopped.clear()
            now = 0.0
            captures = 0
            sleeps = []
            async def capture(_frame):
                nonlocal now, captures
                now += capture_seconds
                captures += 1
                if captures == 3:
                    self.worker.stopped.set()
            async def sleep(delay):
                nonlocal now
                sleeps.append(delay)
                now += delay
            self.worker.audio_source.capture_frame = AsyncMock(side_effect=capture)
            with patch.object(bridge.time, 'monotonic', side_effect=lambda: now), patch.object(bridge.asyncio, 'sleep', side_effect=sleep):
                await self.worker.return_audio()
            self.assertEqual(captures, 3)
            self.assertAlmostEqual(now, 3 * max(0.020, capture_seconds))
            for duration in sleeps:
                self.assertAlmostEqual(duration, max(0, 0.020 - capture_seconds))

    async def test_only_expected_livekit_identity_is_subscribed(self):
        publication = MagicMock(kind=bridge.rtc.TrackKind.KIND_AUDIO)
        self.worker.track_published(publication, types.SimpleNamespace(identity='intruder'))
        publication.set_subscribed.assert_not_called()
        self.worker.track_published(publication, types.SimpleNamespace(identity='caller'))
        publication.set_subscribed.assert_called_once_with(True)

    async def test_private_room_selects_remote_identity_and_rejects_second_remote(self):
        self.worker.daily_participant({'id': 'self', 'info': {'isLocal': True}})
        self.assertIsNone(self.worker.pal_id)
        self.worker.daily_participant({'id': 'pal', 'info': {'isLocal': False}})
        self.assertEqual(self.worker.pal_id, 'pal')
        self.worker.client.set_audio_renderer.assert_called_once()
        self.worker.daily_participant({'id': 'another', 'info': {'isLocal': False}})
        self.assertTrue(self.worker.failed)
        self.assertTrue(self.worker.stopped.is_set())

    async def test_return_media_ignores_wrong_participant_and_screen_tracks(self):
        self.worker.pal_id = 'pal'
        data = types.SimpleNamespace(sample_rate=48000, bits_per_sample=16, num_channels=1, audio_frames=b'\x01\x00')
        self.worker.receive_audio('intruder', data, 'microphone')
        self.worker.receive_audio('pal', data, 'screenAudio')
        self.assertIsNone(self.worker.audio.take())
        self.worker.receive_audio('pal', data, 'microphone')
        self.assertEqual(self.worker.audio.take(), b'\x01\x00')

    async def test_camera_mute_stops_daily_input_and_pal_departure_ends_call(self):
        self.worker.camera_enabled = True
        self.worker.track_muted(types.SimpleNamespace(kind=bridge.rtc.TrackKind.KIND_VIDEO), types.SimpleNamespace(identity='caller'))
        self.worker.client.update_inputs.assert_called_with({'camera': {'isEnabled': False}})
        self.worker.pal_id = 'pal'
        self.worker.daily_left({'id': 'pal'})
        self.assertTrue(self.worker.stopped.is_set())

    async def test_cleanup_is_idempotent_and_discards_media(self):
        self.worker.audio.put(b'private media')
        await self.worker.close()
        await self.worker.close()
        self.worker.client.release.assert_called_once()
        self.worker.room.disconnect.assert_awaited_once()
        self.assertIsNone(self.worker.audio.take())


class QueueTests(unittest.TestCase):
    def test_queues_keep_latest_frames_with_fixed_memory(self):
        queue = bridge.LatestFrames(2)
        for frame in range(100):
            queue.put(frame)
        self.assertEqual(queue.take(), 98)
        self.assertEqual(queue.take(), 99)
        self.assertIsNone(queue.take())


if __name__ == '__main__':
    unittest.main()
