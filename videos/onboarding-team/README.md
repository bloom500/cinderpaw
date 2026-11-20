# Museum day

The desktop welcome film runs for 29 seconds at 1280 × 720 and 24 fps. It uses the app’s Cubby frames, teammate portrait and interface sounds. Both screenshots in `public/` use the fictional school trip from the offline onboarding example.

From this directory, with Node, npm and FFmpeg installed, run:

```sh
npm ci
npm run render -- ../../frontend-react/src/assets/onboarding/your-ai-team.mp4
ffmpeg -y -i ../../frontend-react/src/assets/onboarding/your-ai-team.mp4 -c:v libvpx-vp9 -pix_fmt yuv420p -crf 31 -b:v 0 -row-mt 1 -threads 3 -cpu-used 4 -c:a libopus -b:a 80k ../../frontend-react/src/assets/onboarding/your-ai-team.webm
ffmpeg -y -ss 2 -i ../../frontend-react/src/assets/onboarding/your-ai-team.mp4 -frames:v 1 -quality 90 ../../frontend-react/src/assets/onboarding/your-ai-team-poster.webp
```

To update the source image, open **Try the team → The source** and capture the note and reply together. The final shot pans through the user question and Cubby’s answer captured in the desktop chat. Keep the question above the answer so each is readable during the pan.
