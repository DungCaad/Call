@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"

set "BRANCH=main"
set "COMMIT_MSG=%~1"
if not defined COMMIT_MSG set "COMMIT_MSG=Update project"

git add -A
if errorlevel 1 goto :failed

git diff --cached --quiet
if errorlevel 1 goto :commit
echo Khong co thay doi moi de commit.
goto :push

:commit
git commit -m "%COMMIT_MSG%"
if errorlevel 1 goto :failed

:push
git push origin %BRANCH%
if errorlevel 1 goto :failed
echo.
echo Da push len GitHub thanh cong.
pause
exit /b 0

:failed
echo.
echo Push that bai. Hay kiem tra thong bao loi o tren.
pause
exit /b 1
