// The ONE permission that lets Apex upload to YouTube. It lives in its own file on purpose: worker/social-youtube.mjs
// (numbers, connect, disconnect) promises on the privacy page to ask only for read permissions, and its test reads that
// file's source to prove it. The upload permission is requested only by the separate "Allow posting" connect, which asks
// for the two read permissions AND this one. youtube.upload is the narrowest permission that can call videos.insert.
export const YT_UPLOAD_SCOPE = "https://www.googleapis.com/auth/youtube.upload";

// True when the stored permission list (a space separated text, as Google gave it) holds the upload permission.
export function youtubeCanUpload(conn) {
    return !!conn && String(conn.scopes || "").split(/[\s,]+/).indexOf(YT_UPLOAD_SCOPE) !== -1;
}
