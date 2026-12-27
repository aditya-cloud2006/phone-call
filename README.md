# Private Call PWA

A private two-person audio/video call app.

## What it does

- One default private room, like a chat app. No new link to create per call.
- Both people tap Join and enter the same secret code; the call then starts
  automatically. The first person waits in the room for the second.
- Only two people can be in the room. A third join attempt is rejected.
- The secret code is hashed in the browser and is never saved by the app.
- Video call and audio-only call.
- Mute, camera on/off, front/back camera switch, end call.
- Call timer and connection quality (Direct/Relay + delay in ms).
- Installable PWA on Android Chrome.
- No account, no contacts, no recording, no database, and no call-history list in the app.
- If one person leaves, the other stays in the room and the call becomes
  active again when the partner rejoins with the same secret code.

## Important truth about privacy

The app itself saves no call history. The service worker caches only the app
files (HTML/CSS/JS/icons) so the PWA can install; it does not cache audio,
video, room codes, or calls.

WebRTC media is encrypted between the two devices. However, the signalling
service (PeerJS Cloud) and, when needed, the TURN relay provider can see
technical connection metadata such as IP addresses and connection timing.
So this is private, but no internet call can honestly promise "zero trace".

## How to use

1. Put this folder on an HTTPS website (see deployment below).
2. Both people open the same HTTPS link once and install the PWA if they want.
3. Decide one shared secret code together. A longer code is safer than a
   short PIN, which can be guessed. The code is never shown on the page.
4. Both people open the app, tap **Join room**, and enter the same code.
5. The first person waits in the room. When the second person joins, the
   call becomes active automatically.

There is no background incoming-call ring like WhatsApp. Both people must
open the app and join the room. That is the main limit of a PWA.

## Deploy it (choose one)

Camera/microphone and PWA install need HTTPS. Opening `index.html` as a file
will not work properly for a real call.

### Option A: Cloudflare Pages (recommended, free)

1. Open Cloudflare Dashboard → Workers & Pages → Create → Pages → Upload assets.
2. Upload the **contents** of this folder (or the zip if the uploader accepts it).
3. Deploy. Cloudflare gives an HTTPS `*.pages.dev` link.
4. Open that link on both phones and install the PWA.

### Option B: Netlify Drop (free)

1. Open Netlify Drop in a browser.
2. Drag this whole folder onto it.
3. Use the HTTPS link Netlify gives you.

### Option C: GitHub Pages

1. Create a repository and upload these files to the root.
2. Repository Settings → Pages → Deploy from branch → `main` / root.
3. Use the HTTPS GitHub Pages link.

## Final reliability step: your own TURN server

This first version uses PeerJS Cloud for signalling and Metered Open Relay's
public demo TURN credentials as a fallback. Demo TURN is shared and can be
rate-limited, so a call on strict mobile networks is not guaranteed forever.

For the final version:

1. Create a free Metered account (Open Relay).
2. Generate TURN credentials.
3. In `app.js`, replace the three `openrelay.metered.ca` TURN entries inside
   `ICE_SERVERS` with your own generated `iceServers` values.
4. Redeploy.

Do not share your Metered account password with anyone. TURN credentials are
meant to be used by the browser, but your free quota should remain yours.

## Test checklist

- [ ] Open the HTTPS link on phone 1, tap Join, enter the secret code.
- [ ] On phone 2, tap Join and enter the same secret code; allow camera/mic.
- [ ] Check the call becomes active automatically on both phones.
- [ ] Check both voices, both videos, mute, camera off, camera switch.
- [ ] One person leaves; the other stays in the room. Rejoin and confirm
      the call becomes active again.
- [ ] A third phone with the same code cannot enter while two are in call.
- [ ] Repeat on mobile data (not only Wi-Fi) from two different places.
- [ ] Install the PWA from Chrome menu / Install button on both phones.
- [ ] Try an audio-only call on a weak network.

## Files

- `index.html` — app screen
- `styles.css` — mobile-first design
- `app.js` — WebRTC/PeerJS call logic
- `manifest.webmanifest` — PWA install settings
- `sw.js` — app-file cache only; no call data
- `icon-192.png`, `icon-512.png` — PWA icons
