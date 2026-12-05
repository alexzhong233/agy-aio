@echo off
chcp 65001 >nul 2>&1
setlocal EnableExtensions

rem agy-aio 可视化配置面板入口（Windows CMD）。
rem 本脚本负责在常见安装路径探测 Node.js >= 18.18.0，然后转交给 bin\agy-aio.mjs ui。

set "NODE_BIN="
set "FOUND_ANY=0"

for /f "delims=" %%I in ('where node 2^>nul') do (
  call :try_node "%%I"
  if defined NODE_BIN goto :node_ready
)

if defined ProgramFiles call :try_node "%ProgramFiles%\nodejs\node.exe"
if defined NODE_BIN goto :node_ready

if defined ProgramFiles(x86) call :try_node "%ProgramFiles(x86)%\nodejs\node.exe"
if defined NODE_BIN goto :node_ready

if defined LOCALAPPDATA call :try_node "%LOCALAPPDATA%\Programs\nodejs\node.exe"
if defined NODE_BIN goto :node_ready

if defined USERPROFILE call :try_node "%USERPROFILE%\.volta\bin\node.exe"
if defined NODE_BIN goto :node_ready

if defined NVM_SYMLINK call :try_node "%NVM_SYMLINK%\node.exe"
if defined NODE_BIN goto :node_ready

if defined USERPROFILE call :try_node "%USERPROFILE%\scoop\shims\node.exe"
if defined NODE_BIN goto :node_ready

echo.
if "%FOUND_ANY%"=="1" (
  echo [错误] 检测到 Node.js，但版本低于 18.18.0。
  echo [ERROR] Node.js was found, but version is older than 18.18.0.
) else (
  echo [错误] 未检测到 Node.js。
  echo [ERROR] Node.js was not found.
)
echo.
echo 请安装或升级 Node.js 18.18.0 或更高版本：
echo   winget install OpenJS.NodeJS.LTS
echo   https://nodejs.org/
echo.
if "%~1"=="" pause
exit /b 1

:try_node
set "_CAND=%~1"
if "%_CAND%"=="" exit /b 0
if not exist "%_CAND%" exit /b 0
set "FOUND_ANY=1"
"%_CAND%" -e "const [M,m]=process.versions.node.split('.').map(Number); if(M<18||(M===18&&m<18)) process.exit(1)" >nul 2>&1
if not errorlevel 1 set "NODE_BIN=%_CAND%"
exit /b 0

:node_ready
if not exist "%~dp0bin\agy-aio.mjs" (
  echo.
  echo [错误] 找不到 CLI 入口：%~dp0bin\agy-aio.mjs
  echo [ERROR] CLI entry not found: %~dp0bin\agy-aio.mjs
  echo.
  if "%~1"=="" pause
  exit /b 1
)

"%NODE_BIN%" "%~dp0bin\agy-aio.mjs" ui %*
set EXIT_CODE=%errorlevel%

rem 仅在出错且从资源管理器双击运行时暂停，避免自动化调用被挂起。
if not "%EXIT_CODE%"=="0" if "%~1"=="" pause
exit /b %EXIT_CODE%
