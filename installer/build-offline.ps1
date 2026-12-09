<#
  Packs a finished OpenJutsuUpgrade install (Python, Node.js, ComfyUI, packs, models, built app) into a
  self-extracting 7-Zip archive split into volumes, to copy to a PC without internet.

    OpenJutsuUpgrade-Offline.exe        small extractor: double-click, choose a folder
    OpenJutsuUpgrade-Offline.7z.001...  the data (keep them next to the .exe)

  On the other PC: run the .exe, pick a folder, then double-click "Start OpenJutsuUpgrade.bat" inside it.
  The only thing it cannot carry is the NVIDIA driver (580 or newer).

  Model weights are already compressed, so they are stored as-is (-mx0); fast, and the bundle is about the
  size of the install. Do not publish the bundle: several model licenses do not allow redistribution.

  Usage: build-offline.ps1 [-Root C:\OpenJutsuUpgrade] [-Out <folder>] [-VolumeSize 4000m]
#>
param(
  [string]$Root = "$env:SystemDrive\OpenJutsuUpgrade",
  [string]$Out = (Join-Path ([Environment]::GetFolderPath("Desktop")) "OpenJutsuUpgrade-Offline"),
  [string]$VolumeSize = "4000m",
  [string]$SevenZip = ""
)
$ErrorActionPreference = "Stop"

if (-not $SevenZip) {
  foreach ($c in @("$env:ProgramFiles\7-Zip\7z.exe", "${env:ProgramFiles(x86)}\7-Zip\7z.exe", (Get-Command 7z.exe -ErrorAction SilentlyContinue).Source)) {
    if ($c -and (Test-Path $c)) { $SevenZip = $c; break }
  }
}
if (-not $SevenZip) { throw "7-Zip (7z.exe) is needed to build the bundle: https://www.7-zip.org" }
$sfx = Join-Path (Split-Path $SevenZip) "7z.sfx"
if (-not (Test-Path $sfx)) { throw "7z.sfx not found next to $SevenZip." }
foreach ($need in @("tools\python\python.exe", "tools\node\node.exe", "ComfyUI\main.py", "app\.next", "Start OpenJutsuUpgrade.bat")) {
  if (-not (Test-Path (Join-Path $Root $need))) { throw "$Root is not a finished install ($need is missing). Run install.ps1 first." }
}

New-Item -ItemType Directory -Force $Out | Out-Null
$name = Join-Path $Out "OpenJutsuUpgrade-Offline"
Remove-Item "$name.exe", "$name.7z.*" -ErrorAction SilentlyContinue

$readme = Join-Path $Out "LEIA-ME - README.txt"
@"
OpenJutsuUpgrade - offline bundle

1. Keep OpenJutsuUpgrade-Offline.exe and all OpenJutsuUpgrade-Offline.7z.### files in the same folder.
2. Double-click OpenJutsuUpgrade-Offline.exe and choose where to put it (for example C:\).
   It creates an OpenJutsuUpgrade folder there (about the size of these files).
3. Open that folder and double-click "Start OpenJutsuUpgrade.bat". The browser opens at http://127.0.0.1:3000.

Needs: Windows 10/11 64-bit, an NVIDIA GPU with 12 GB+ VRAM, NVIDIA driver 580 or newer, 32 GB RAM recommended.

---

1. Mantenha OpenJutsuUpgrade-Offline.exe e todos os arquivos OpenJutsuUpgrade-Offline.7z.### na mesma pasta.
2. Clique duas vezes em OpenJutsuUpgrade-Offline.exe e escolha onde extrair (por exemplo C:\).
3. Abra a pasta OpenJutsuUpgrade criada e clique duas vezes em "Start OpenJutsuUpgrade.bat".

Requer: Windows 10/11 64 bits, GPU NVIDIA com 12 GB+ de VRAM, driver NVIDIA 580 ou mais novo, 32 GB de RAM recomendados.
"@ | Set-Content -Path $readme -Encoding UTF8

# Archive the folder itself, so extraction creates OpenJutsuUpgrade\. Leave out caches and the installer's downloads.
$parent = Split-Path -Parent (Resolve-Path $Root).Path
$leaf = Split-Path -Leaf (Resolve-Path $Root).Path
Push-Location $parent
try {
  & $SevenZip a "-sfx$sfx" "-v$VolumeSize" -mx0 -mmt=on -bsp1 "$name.exe" $leaf `
    "-xr!$leaf\downloads" "-xr!$leaf\tools\uv-cache" "-xr!__pycache__" "-xr!$leaf\install.log" `
    "-xr!$leaf\ComfyUI\output\*" "-xr!$leaf\ComfyUI\temp" "-xr!$leaf\ComfyUI\user"
  if ($LASTEXITCODE -ne 0) { throw "7-Zip failed (exit $LASTEXITCODE)." }
  & $SevenZip t "$name.7z.001" -bso0 -bsp1
  if ($LASTEXITCODE -ne 0) { throw "The bundle failed its integrity test." }
} finally { Pop-Location }

$files = Get-ChildItem "$name.*"
Write-Host ("Bundle ready in {0}: {1} files, {2:N1} GB, integrity test passed." -f $Out, $files.Count, (($files | Measure-Object Length -Sum).Sum / 1GB)) -ForegroundColor Green
