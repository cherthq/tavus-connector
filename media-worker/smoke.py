"""Exercise installed native SDK objects and media formats without joining a room."""
import asyncio
from bridge import Bridge, Daily, LogLevel, rtc


async def main():
    Daily.init(log_level=LogLevel.Off)
    worker = Bridge({"bridgeIdentity": "offline-bridge", "agentIdentity": "offline-agent"})
    try:
        worker.client.update_subscription_profiles({"base": {
            "camera": "unsubscribed", "microphone": "unsubscribed",
            "screenVideo": "unsubscribed", "screenAudio": "unsubscribed",
        }})
        await worker.audio_source.capture_frame(rtc.AudioFrame(bytes(1920), 48000, 1, 960))
        camera = Daily.create_camera_device("offline-camera", 320, 240, color_format="RGBA")
        image = bytes(320 * 240 * 4)
        camera.write_frame(image)
        worker.video_source.capture_frame(rtc.VideoFrame(320, 240, rtc.VideoBufferType.RGBA, image))
    finally:
        await worker.close()
    print("Native SDK media-format and cleanup smoke passed; no room joined.")


asyncio.run(main())
