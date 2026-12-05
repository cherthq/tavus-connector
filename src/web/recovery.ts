/** Only known internal codes become UI copy; never display upstream error bodies. */
const messages: Record<string, string> = {
  call_failed:
    "Your last call could not finish. Check your Chert allowance and Tavus connection, then try FaceTime again.",
  session_expired:
    "Your setup session expired. Reload this page and connect Chert again.",
  signin_required: "Connect Chert again to continue setting up your PAL.",
  login_expired: "Your Chert sign-in expired. Start a new Chert connection.",
  pilot_invite_required:
    "This project is not invited to the pilot yet. Use your invited Chert project or contact the pilot organizer.",
  line_busy:
    "This line is in a call. Wait for it to finish, then try again, or connect another line.",
  call_in_progress:
    "End your current call before changing your PAL or Tavus key.",
  line_occupied:
    "This line already has a connection. Connect Chert again and choose another line.",
  line_unavailable:
    "This line is unavailable for video. Connect Chert again and choose an eligible line.",
  video_unavailable:
    "This line is unavailable for video. Connect Chert again and choose an eligible line.",
  face_required:
    "This PAL needs a face. Open PAL settings, add a face, then refresh the PAL list.",
  allowance_exhausted:
    "Your Chert call allowance is used up. Check your Chert plan before calling again.",
  allowance_expired:
    "Your Chert allowance expired. Renew your Chert plan before calling again.",
  cleanup_pending:
    "Your previous call is still ending. Wait a moment and try again.",
  connection_disabled:
    "This connection is disconnecting or disconnected. Start a new Chert connection when cleanup finishes.",
  key_required: "Add your Tavus API key to choose a PAL.",
  invalid_key: "Enter a valid Tavus API key from PAL Maker.",
  grant_missing: "Your Chert access ended. Connect Chert again.",
  grant_revoked: "Your Chert access was revoked. Connect Chert again.",
  grant_scope_changed:
    "Your Chert project or line changed. Connect Chert again to confirm the correct line.",
};
export function recoveryMessage(code: string | undefined): string | undefined {
  return code ? messages[code] : undefined;
}
