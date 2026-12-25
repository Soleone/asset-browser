#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."

url=http://127.0.0.1:4312/
if curl -s --max-time 1 -o /dev/null "$url"; then echo "Stop the server on port 4312 before recording." >&2; exit 1; fi
pnpm demo:build
scratch=$(mktemp -d)
session="supplydrop-capture-$$"
browser=(agent-browser --session "$session")
pnpm --dir web exec vp preview --mode showcase --host 127.0.0.1 --port 4312 --strictPort >"$scratch/server.log" 2>&1 &
server=$!
cleanup() {
  "${browser[@]}" close >/dev/null 2>&1 || true
  kill "$server" 2>/dev/null || true
  rm -rf "$scratch"
}
trap cleanup EXIT
for _ in {1..40}; do
  if ! kill -0 "$server" 2>/dev/null; then cat "$scratch/server.log"; exit 1; fi
  if curl -fs --max-time 1 "$url" >/dev/null; then break; fi
  sleep 0.25
done
curl -fs --max-time 1 "$url" >/dev/null

"${browser[@]}" open "$url"
"${browser[@]}" set viewport 1280 800
"${browser[@]}" record start "$scratch/showcase.webm" "$url"
"${browser[@]}" wait --text '60+ assets'
sleep 1.2
"${browser[@]}" find role searchbox click --name 'Search assets'
"${browser[@]}" keyboard type 'red dragon'
"${browser[@]}" wait --text '1 asset'
sleep 0.7
"${browser[@]}" find role button click --name 'red-dragon_1'
"${browser[@]}" wait --fn 'document.querySelector("[role=dialog] canvas")?.clientWidth > 100 && !document.querySelector("[role=dialog] img")'
sleep 1.5
"${browser[@]}" find role button click --name 'Wireframe'
sleep 0.9
"${browser[@]}" find role button click --name 'Close' --exact
"${browser[@]}" wait --fn '(() => { const b = document.querySelector("header button"); const r = b.getBoundingClientRect(); return b.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); })()'
"${browser[@]}" find role button click --name 'Supplydrop' --exact
"${browser[@]}" wait --text '60+ assets'
sleep 1.1
"${browser[@]}" record stop

# Trim navigation and the unused footer space; keep the real UI, including the sample disclosure.
ffmpeg -v error -y -ss 0.45 -i "$scratch/showcase.webm" -an \
  -vf 'crop=iw:ih*0.89:0:0,scale=960:-2,fps=12' \
  -c:v libwebp_anim -quality 78 -compression_level 6 -loop 0 "$scratch/showcase.webp"
mv "$scratch/showcase.webp" docs/media/showcase.webp
