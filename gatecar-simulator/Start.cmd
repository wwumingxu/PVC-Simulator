@echo off
setlocal EnableExtensions DisableDelayedExpansion
set "PYTHONDONTWRITEBYTECODE=1"
cd /d "%~dp0"
if not exist "%~dp0..\runtime\" goto source
if not exist "%~dp0..\runtime\python\python.exe" (
  echo The portable runtime is missing. Please extract the complete Windows ZIP.
  pause
  exit /b 1
)
set "PVC_SIMULATOR_OFFLINE=1"
"%~dp0..\runtime\python\python.exe" -B -u "%~dp0start.py" --windows-launcher %*
goto finished

:source
where py >nul 2>nul
if not errorlevel 1 (
  py -3 "%~dp0start.py" --windows-launcher %*
) else (
  python "%~dp0start.py" --windows-launcher %*
)
:finished
set "pvc_exit=%errorlevel%"
if "%pvc_exit%"=="1223" exit /b 1223
if not "%pvc_exit%"=="0" pause
exit /b %pvc_exit%
