@echo off
setlocal
cd /d "%~dp0"
if not exist ".env" copy /y ".env.example" ".env" >nul
if /i "%~1"=="prod" (set "UW_ENV=prod") else (if not defined UW_ENV set "UW_ENV=dev")
if not exist "..\web\dist\index.html" (
  echo Building web assets...
  call npm --prefix ..\web run build
  if errorlevel 1 goto :fail
)
echo Starting server: UW_ENV=%UW_ENV% ^(edit .env for port/host/db^)
call npm run start
goto :eof
:fail
echo Failed to start.
exit /b 1
