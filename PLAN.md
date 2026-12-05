# Tavus PAL on FaceTime

The pilot lets a creator call their existing Tavus PAL from the FaceTime app on an iPhone. Chert supplies the Apple line and call transport. Tavus supplies the PAL's face, voice, behavior and conversation. Start with one PAL per connection and the creator's verified phone. The first milestone is a working call on a physical iPhone. Media quality and interoperability still need that test.

## Creator onboarding

| Screen | Interaction | When a choice is needed |
| --- | --- | --- |
| **Connect Chert** | Sign in or create an account. Show the selected project name and callable line together, and reuse existing phone verification. | If several lines qualify, show one combined project and line picker. If none qualifies, offer an eligible trial line with its limits. Explain busy or occupied lines and let the creator choose another. Preserve existing bindings. |
| **Connect Tavus** | Open PAL Maker's API Key page. Ask the creator to make a key named Chert and paste it once. Validate it server-side and list their PALs by name. | The key identifies the Tavus account. Preselect a single eligible PAL, show a picker for several, and offer **Create a PAL** and **Refresh** for an empty list. If a PAL needs a face, link to its settings and recheck on return. |
| **FaceTime your PAL** | Show the PAL name, Chert line, Chert allowance and that Tavus bills conversation usage to the connected account. Offer **FaceTime [PAL name]** and **Save contact**. On desktop, provide a QR code opening the same action on iPhone. | A declined or failed call returns to the ready screen with a specific recovery action. A returning creator can change the PAL or disconnect without repeating signup. |

Tavus documents API-key creation, account-owned PAL discovery and the face requirements for a conversation. Fetch all relevant pages of user-owned PALs. Encrypt the Tavus key on the server. The QR code may contain the callable Chert line. Keep setup credentials out of shareable links and exclude credentials and phone numbers from analytics and logs. [PAL Maker keys](https://maker.tavus.io/dev) · [Authentication](https://docs.tavus.io/api-reference/authentication.md) · [List PALs](https://docs.tavus.io/api-reference/pals/list-pals.md)

## Call implementation

1. Reuse the Nomi connector's sign-in, phone verification, binding lifecycle and relay patterns. Generalize the Chert-side connector authorization for a Tavus-specific client, scoped to its approved project and line. Recheck the line's ownership, video eligibility, caller access and allowance before accepting a call. The user should never have to paste a Chert project key. [Nomi control client](https://github.com/cherthq/nomi-connector/blob/75b044756a02f0c7857e80ec71449a3a7d77f5a5/src/chert/control.ts)
2. On the first authorized incoming video offer, start a private Tavus conversation with the saved PAL ID and its configured face. Use the returned room URL and meeting token server-side. Prototype a participant that joins that room and the Chert media session. Forward caller audio and available camera video to Tavus and publish only the PAL's audio and video back to FaceTime. Select tracks by participant identity to prevent echo and self-subscription. [Create conversation](https://docs.tavus.io/api-reference/conversations/create-conversation.md)
3. Use Tavus's full conversation pipeline so its turn-taking, speech, and perception survive the bridge. The standard LiveKit avatar plug-in only renders a face over a separately supplied voice assistant. Where PAL memory is enabled, use the same opaque participant tag for repeat calls from this owner and distinct tags across users. Verify with a second call. [Tavus LiveKit integration](https://docs.tavus.io/sections/integrations/livekit.md) · [Conversation participant settings](https://docs.tavus.io/api-reference/conversations/create-conversation.md)
4. Persist the Chert call ID, Tavus conversation ID and state. Deduplicate offers and callbacks. Reconcile ambiguous creation outcomes before retrying. End both rooms on hangup, connection timeout, grant revocation or allowance expiry. Apply a Tavus duration limit as a backstop. Disconnect revokes the Chert grant and deletes the saved Tavus credential.

## Delivery and acceptance

- **Prove the media path.** Use a pilot PAL and a physical iPhone. Ask about a fact unique to the PAL, interrupt mid-answer, hold an object up to the camera and try a camera-off call. Measure answer time, lip sync and interruption recovery. End calls from both sides and verify when both providers stop counting usage.
- **Build onboarding.** Exercise new and existing accounts, zero/one/many PALs, an invalid key, missing face, occupied line and a returning user. Test the call button, QR and saved contact on devices. Verify no room starts during signup or link preview.
- **Run a creator pilot.** Test provider timeout, duplicate delivery, service restart and disconnect during a call. Record completed first calls, repeat callers and connected minutes without retaining conversations. Open calling to invited testers only after their access and usage limits are explicit.

## Nomi style and rich links

Use the implemented Nomi connector as the visual reference. Match its mobile layout, spacing, type, light and dark themes, Chert mark, buttons, and setup and recovery screens. This repo includes the original [Chert logo](assets/chert-logo.png) and [preview PNG](assets/nomi-preview.png). Use the preview PNG for the favicon, Open Graph image and Twitter large-image card. Keep the original image bytes for this pilot. Use Tavus-specific page titles, descriptions and canonical URLs, and artwork-specific alt text. Serve both assets on this connector's origin with Nomi's digest-based cache URLs. Verify unauthenticated preview requests, image dimensions (894 × 644), and an actual iMessage link preview. [Reference layout and metadata](https://github.com/cherthq/nomi-connector/blob/75b044756a02f0c7857e80ec71449a3a7d77f5a5/src/web/pages.ts) · [Reference assets](https://github.com/cherthq/nomi-connector/blob/75b044756a02f0c7857e80ec71449a3a7d77f5a5/src/web/assets.ts)

## Instructions for the implementing agent

Work in `/Users/garygao/tavus-connector`. Commit and push to [cherthq/tavus-connector](https://github.com/cherthq/tavus-connector) after each coherent, verified milestone. Use concise imperative commit messages and push the active branch to `origin` throughout implementation. Verify the remote commit SHA after each push. Record checks run and outstanding device tests in the handoff so the next agent can resume from the remote branch.
