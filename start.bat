@echo off
echo Starting Gorgon NPC Tracker...

where node >nul 2>&1
if %errorlevel% neq 0 (
    echo ERROR: Node.js is not installed.
    echo Download it from https://nodejs.org and install it, then run this again.
    pause
    exit /b 1
)

if not exist node_modules (
    echo Installing dependencies...
    npm install
)

echo.
echo Tracker running at http://localhost:3000
echo Press Ctrl+C to stop.
echo.

start "" http://localhost:3000
node server.js
