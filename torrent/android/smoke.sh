#!/usr/bin/env bash
# Emulator smoke test (used by .github/workflows/torrent.yml): open the app a few times, add a
# download, go home, reopen, then fail if Android logged a crash for the app.
set -u
APK=${1:-apk/OpenPlayerTorrent.apk}
P=io.github.adhilbit.opentorrent
adb install -r -g "$APK" || exit 1
adb logcat -c
for i in 1 2 3; do
  adb shell monkey -p $P -c android.intent.category.LAUNCHER 1 > /dev/null
  sleep 12
  adb shell input keyevent KEYCODE_HOME
  sleep 8
done
adb shell am start -a android.intent.action.VIEW \
  -d "magnet:?xt=urn:btih:08ada5a7a6183aae1e09d831df6748d566095a10&dn=Sintel&tr=udp%3A%2F%2Ftracker.opentrackr.org%3A1337%2Fannounce&tr=udp%3A%2F%2Fopen.demonii.com%3A1337%2Fannounce&tr=udp%3A%2F%2Ftracker.torrent.eu.org%3A451%2Fannounce&ws=https%3A%2F%2Fwebtorrent.io%2Ftorrents%2F" $P/.MainActivity
sleep 20
adb shell input keyevent KEYCODE_HOME
# Let it download in the background for a while, reporting progress from the notification.
for i in 1 2 3 4 5 6; do
  sleep 15
  echo "after $((i*15))s: $(adb shell dumpsys notification --noredact | grep -A12 "pkg=$P" | grep -oE 'android.(title|text)=[^,]*' | tr '\n' ' ')"
done
adb shell monkey -p $P -c android.intent.category.LAUNCHER 1 > /dev/null
sleep 15
adb logcat -d > logcat.txt || true
PID=$(adb shell pidof $P | tr -d '\r')
echo "--- app log (warnings and errors):"
grep -E "OpenTorrent|libtorrent" logcat.txt | head -20
[ -n "$PID" ] && grep -E "^\S+ \S+ +$PID " logcat.txt | grep -E " [WEF] " | head -60
echo "--- downloaded files:"; adb shell ls -la "/sdcard/Download/OpenPlayer Torrent" "/sdcard/Download/OpenPlayer Torrent/Sintel" 2>&1 | head -20
echo "--- app process:"; adb shell pidof $P || echo "(not running)"
echo "--- app's notifications:"; adb shell dumpsys notification --noredact | grep -A3 "pkg=$P" | head -20 || true
PAT='FATAL EXCEPTION|did not then call|ForegroundServiceDidNotStart|Fatal signal|ANR in '"$P"
if grep -E "$PAT" logcat.txt | grep -q .; then
  echo "::error::The app crashed"
  grep -B2 -A30 -E "$PAT" logcat.txt | head -150
  exit 1
fi
echo "No crash found."
