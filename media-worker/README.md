# Media worker

One Python process per call bridges raw media between the call-scoped LiveKit room and a private Tavus Daily conversation. Tavus owns speech, turn-taking, perception and PAL memory. No substitute speech model or avatar-only plugin is used.

Install with Python 3.11+ on Linux:

```sh
python3 -m venv .venv
.venv/bin/pip install -r media-worker/requirements.txt
.venv/bin/python -m unittest discover -s media-worker -p 'test_*.py' -v
.venv/bin/python media-worker/smoke.py
```

The tests fake transports. The smoke creates actual installed SDK objects and exercises raw frame formats and cleanup, without joining a room. Neither proves end-to-end FaceTime. macOS can load both SDKs for offline checks but emits duplicate Objective-C WebRTC class warnings; production uses Linux.

The Dockerfile uses Debian Trixie and its GCC 14 runtime. Daily 0.38.0's Linux ARM64 wheel installs successfully on Bookworm but fails on import with `undefined symbol: __arm_tpidr2_save`. Do not downgrade the runtime base to Bookworm. Image builds execute the native smoke and Python tests as the non-root runtime user, so installing a wheel without loading it cannot pass the build.

Validate the deployment architecture explicitly. For ARM64:

```sh
docker build --platform linux/arm64 -t tavus-connector:pilot-arm64 .
docker run --rm --platform linux/arm64 --network none --read-only --tmpfs /tmp tavus-connector:pilot-arm64 /app/.venv/bin/python media-worker/smoke.py
docker run --rm --platform linux/arm64 --network none --read-only --tmpfs /tmp tavus-connector:pilot-arm64 /app/.venv/bin/python -m unittest discover -s media-worker -p 'test_*.py' -v
```

For AMD64 use `linux/amd64` and `tavus-connector:pilot-amd64` in those commands. Network-disabled checks need no Tavus credentials, cannot join a billable room, and must pass again when changing SDK or base-image versions. The Dockerfile intentionally does not force one platform; deployment should select an image built and checked for its actual architecture.

The TypeScript controller sends credentials through stdin, with a minimal environment. Native stderr is suppressed; stdout emits only fixed JSON lifecycle events. No media or credential files are written. The parent must persist call/provider IDs and end both provider rooms even if this process exits unexpectedly.

`ready` means LiveKit connected and the PAL return tracks were published. The worker publishes transport silence so Chert can complete its audio-ready gate. `enable` must come from Chert's authenticated `bridge_ready` signal. Only then does the worker join Daily, preserving the PAL greeting. `enabled` confirms Daily join, not PAL video availability or physical-device acceptance.

Create the Tavus conversation with `require_auth: true` and `max_participants: 2`. The worker pins the sole remote Daily participant ID and fails if a second remote appears. It subscribes only to the configured Chert bridge participant and sends only pinned PAL camera/microphone media back. Camera mute disables Daily camera input; republished tracks retire the old reader. PCM is 48 kHz mono, return audio is bounded to 100 ms, and video retains only the latest frame. SDKs negotiate network codecs separately; decode/re-encode latency and lip sync need a real-device baseline.

Commands are JSON lines: `start`, then `enable`, then `stop`. `start` contains `callId`, `conversationUrl`, `meetingToken`, `livekitUrl`, `agentToken`, `bridgeIdentity`, `agentIdentity`, `roomName`, and absolute millisecond `expiresAt`. Room URLs/tokens are never included in argv. `stop`, stdin EOF, provider departure/disconnect, SIGTERM, expiry or media error release both SDK clients. Parent teardown remains authoritative for provider billing.

Primary SDK contracts checked: [Daily API](https://reference-python.daily.co/api_reference.html), [Daily types](https://reference-python.daily.co/types.html), [LiveKit Python RTC](https://docs.livekit.io/reference/python/livekit/rtc/index.html).
