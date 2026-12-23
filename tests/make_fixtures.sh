#!/bin/sh
# Тестовые файлы. Использование: sh tests/make_fixtures.sh <папка>  (нужны ffmpeg и fontconfig)
set -e
mkdir -p "$1"; cd "$1"
ffmpeg -y -loglevel error -f lavfi -i "color=0x00ff00:s=720x1280:d=4:r=30,drawbox=x=200:y=400:w=320:h=400:color=red:t=fill" -f lavfi -i sine=frequency=440:duration=4 -c:v libvpx -b:v 1M -c:a libvorbis -shortest clip.webm
ffmpeg -y -loglevel error -f lavfi -i sine=frequency=220:duration=3 music.wav
ffmpeg -y -loglevel error -f lavfi -i testsrc=s=800x600 -frames:v 1 photo.png
cp "$(fc-match -f '%{file}' serif)" font.ttf
