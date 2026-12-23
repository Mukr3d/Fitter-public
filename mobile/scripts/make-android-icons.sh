#!/bin/bash
# One-off: turn static/icons/icon-512.png into Android launcher icons and splash screens.
set -u
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
SRC="$ROOT/static/icons/icon-512.png"
RES="$ROOT/mobile/android/app/src/main/res"
mkdir -p /tmp/iconwork

for pair in mdpi:48:108 hdpi:72:162 xhdpi:96:216 xxhdpi:144:324 xxxhdpi:192:432; do
  d=${pair%%:*}
  rest=${pair#*:}
  n=${rest%%:*}
  f=${rest##*:}
  convert "$SRC" -resize "${n}x${n}" "$RES/mipmap-$d/ic_launcher.png" || echo "launcher $d failed"
  convert -size "${n}x${n}" xc:none -fill white -draw "circle $((n/2)),$((n/2)) $((n/2)),0" /tmp/iconwork/mask.png
  convert "$SRC" -resize "${n}x${n}" /tmp/iconwork/sq.png
  convert /tmp/iconwork/sq.png /tmp/iconwork/mask.png -alpha off -compose CopyOpacity -composite "$RES/mipmap-$d/ic_launcher_round.png" || echo "round $d failed"
  inner=$(( f * 62 / 100 ))
  convert "$SRC" -resize "${inner}x${inner}" -background none -gravity center -extent "${f}x${f}" "$RES/mipmap-$d/ic_launcher_foreground.png" || echo "fg $d failed"
done

find "$RES" -name splash.png | while read -r s; do
  size=$(identify -format "%wx%h" "$s")
  W=${size%x*}
  H=${size#*x}
  icon=$(( H * 30 / 100 ))
  convert -size "${W}x${H}" xc:"#FFEB3B" \( "$SRC" -resize "${icon}x${icon}" \) -gravity center -composite "$s" || echo "splash $s failed"
done

echo "--- results"
identify "$RES/mipmap-xxxhdpi/ic_launcher.png" "$RES/mipmap-xxxhdpi/ic_launcher_foreground.png" "$RES/drawable/splash.png"
rm -rf /tmp/iconwork
