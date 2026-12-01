@echo off
REM Copies the root config.js into the extension and the join page.
REM Double-click this after editing config.js, then reload the extension.
cd /d "%~dp0"
copy /Y config.js extension\config.js >nul
copy /Y config.js web\config.js >nul
echo config.js copied to extension\ and web\
echo Now open chrome://extensions and press the reload button on CrewCam.
pause
