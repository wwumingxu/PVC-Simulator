@echo off
call "%~dp0gatecar-simulator\Start.cmd" --editor-home %*
exit /b %errorlevel%
