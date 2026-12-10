@echo off
chcp 65001 >nul
REM 在英文路径创建 junction，绕开 Node 在中文路径下无法启动 esbuild 的问题
REM 右键"以管理员身份运行"本文件

set "TARGET=%~dp0"
set "LINK=C:\ledger-build"

if exist "%LINK%" (
    echo 已存在 %LINK%，先删除旧链接...
    rmdir "%LINK%"
)

mklink /J "%LINK%" "%TARGET:~0,-1%"
if errorlevel 1 (
    echo.
    echo [失败] 创建失败，请确认以管理员身份运行本文件。
    pause
    exit /b 1
)

echo.
echo [成功] 已创建 %LINK% -^> %TARGET%
echo 之后请在新开的终端里执行：cd /c/ledger-build
echo.
pause
