/**
 * Local-only YouTube UMP initplayback fallback handler (zero third-party runtime dependencies).
 *
 * Returns an empty HTTP 200 response for YouTube UMP initplayback requests so the
 * client cleanly falls back to /youtubei/v1/player, which youtube.response.js
 * strips of ads 100% locally on-device without forwarding traffic or keys externally.
 */
$done({
  response: {
    status: 200,
    headers: {
      "Content-Type": "text/plain",
    },
    body: "",
  },
});
