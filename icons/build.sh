#!/bin/sh
# Regenerate the extension icons from the SVG sources.
#
# Needs rsvg-convert (MacPorts: librsvg, Homebrew: brew install librsvg).
# The PNGs are committed, so you only need this after editing an SVG.
#
# Two sources on purpose: mark.svg has three arcs and is unreadable below 48px,
# so 32 and 16 come from the simplified mark-small.svg. See the comments there.

set -e
cd "$(dirname "$0")"

if ! command -v rsvg-convert >/dev/null 2>&1; then
  echo "rsvg-convert not found - install librsvg" >&2
  exit 1
fi

for size in 128 48; do
  rsvg-convert -w $size -h $size mark.svg -o "icon-$size.png"
  echo "icon-$size.png  (from mark.svg)"
done

for size in 32 16; do
  rsvg-convert -w $size -h $size mark-small.svg -o "icon-$size.png"
  echo "icon-$size.png  (from mark-small.svg)"
done
