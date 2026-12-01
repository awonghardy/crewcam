@echo off
REM Opens a SEPARATE Chrome profile with a fake camera + mic (no real webcam needed)
REM and loads the mock Ome.tv page. Your normal Chrome profile is not touched.
REM First time only: in that window go to chrome://extensions, turn on Developer mode,
REM "Load unpacked" the extension folder, open "Details" and enable "Allow access to file URLs".

set "CHROME=%ProgramFiles%\Google\Chrome\Application\chrome.exe"
if not exist "%CHROME%" set "CHROME=%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe"
if not exist "%CHROME%" set "CHROME=%LocalAppData%\Google\Chrome\Application\chrome.exe"
if not exist "%CHROME%" (
  echo Could not find chrome.exe. Edit this file and set CHROME to its full path.
  pause
  exit /b 1
)

start "" "%CHROME%" --user-data-dir="%TEMP%\crewcam-test-profile" ^
  --use-fake-device-for-media-stream ^
  --use-fake-ui-for-media-stream ^
  --autoplay-policy=no-user-gesture-required ^
  "file:///%~dp0mock-ometv.html" "file:///%~dp0..\web\join.html"
