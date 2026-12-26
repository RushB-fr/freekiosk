@echo off
rem Pemulihan darurat tanpa server: buka atau kunci kiosk lewat kabel USB (ADB).
rem Pemakaian:  kiosk-darurat buka  [PIN]
rem             kiosk-darurat kunci [PIN]
rem Syarat: USB debugging aktif di tablet, dan PC ini pernah diizinkan ("Allow USB debugging").
setlocal
set "AKSI=%~1"
set "PIN=%~2"
if /i "%AKSI%"=="buka"  (set "NILAI=false") else if /i "%AKSI%"=="kunci" (set "NILAI=true") else (
  echo Pemakaian: kiosk-darurat buka^|kunci [PIN]
  exit /b 1
)
if "%PIN%"=="" set /p "PIN=PIN FreeKiosk: "

set "ADB=adb"
where adb >nul 2>nul || for /d %%D in ("%LOCALAPPDATA%\Microsoft\WinGet\Packages\Google.PlatformTools*") do set "ADB=%%D\platform-tools\adb.exe"

"%ADB%" devices
for /f "skip=1 tokens=1,2" %%S in ('"%ADB%" devices') do if "%%T"=="device" (
  echo.
  echo == %%S: kiosk_enabled=%NILAI%
  "%ADB%" -s %%S shell am start -n com.freekiosk/.MainActivity --es pin "%PIN%" --ez kiosk_enabled %NILAI%
  rem FreeKiosk restarts to apply the change, but stays behind the home screen if that was open.
  "%ADB%" -s %%S shell sleep 6
  "%ADB%" -s %%S shell am start -n com.freekiosk/.MainActivity >nul 2>nul
)
echo.
echo Selesai. Kalau di tablet muncul "Invalid PIN", PIN-nya salah. FreeKiosk menyala ulang sendiri dalam beberapa detik.
