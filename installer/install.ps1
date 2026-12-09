<#
  OpenJutsuUpgrade installer: sets up everything on a Windows PC that has nothing installed.

  It fetches, all pinned in manifest.json and checked by SHA-256 where the source publishes one:
    uv (Python manager), a portable Python 3.12, a portable Node.js, ComfyUI and its custom-node packs,
    the Python packages (PyTorch for CUDA 13.0 included, from requirements-lock.txt), and the model files.
  Nothing is installed system-wide: no registry entries, no PATH changes. Delete the folder to uninstall.
  Every step can be re-run; finished work is skipped and downloads resume.

  Usage (PowerShell or the .bat next to it):
    install.ps1 [-Root C:\OpenJutsuUpgrade] [-Models core,fixfaces] [-ModelSource D:\ComfyUI\models] [-SkipModels] [-NoShortcut]
  Model groups: core (all modes), fixfaces (Fix faces, head close-up), int8 (the 21 GB INT8 base model, for 24 GB+ cards).
#>
param(
  [string]$Root = "$env:SystemDrive\OpenJutsuUpgrade",
  [string[]]$Models = @("core", "fixfaces"),
  [string]$ModelSource = "",
  [switch]$SkipModels,
  [switch]$NoShortcut
)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$Here = Split-Path -Parent $MyInvocation.MyCommand.Path
$Source = Split-Path -Parent $Here
$M = Get-Content (Join-Path $Here "manifest.json") -Raw | ConvertFrom-Json
$Tools = Join-Path $Root "tools"
$Downloads = Join-Path $Root "downloads"
$AppDir = Join-Path $Root "app"
$Comfy = Join-Path $Root "ComfyUI"
# Windows' own tools, never another curl or tar earlier on PATH (Git Bash ships GNU ones that read "C:" as a host).
$Curl = Join-Path $env:SystemRoot "System32\curl.exe"
$Tar = Join-Path $env:SystemRoot "System32\tar.exe"

New-Item -ItemType Directory -Force $Root, $Tools, $Downloads | Out-Null
try { Start-Transcript -Path (Join-Path $Root "install.log") -Append | Out-Null } catch {}

function Step($text) { Write-Host ""; Write-Host "==> $text" -ForegroundColor Cyan }
function Note($text) { Write-Host "    $text" }
function Warn($text) { Write-Host "    ! $text" -ForegroundColor Yellow }
function Fail($text) { Write-Host ""; Write-Host "X $text" -ForegroundColor Red; try { Stop-Transcript | Out-Null } catch {}; exit 1 }
function Run($exe) {
  $rest = $args
  & $exe @rest
  if ($LASTEXITCODE -ne 0) { Fail "$([IO.Path]::GetFileName($exe)) $($rest -join ' ') failed (exit $LASTEXITCODE). See $Root\install.log." }
}

# robocopy exits 0-7 on success (1 = files copied) and 8+ on failure.
function Robo($from, $to) {
  $rest = $args
  & robocopy.exe $from $to /E /NFL /NDL /NJH /NJS /NP /R:2 /W:2 @rest | Out-Null
  if ($LASTEXITCODE -ge 8) { Fail "Copying $from to $to failed (robocopy $LASTEXITCODE)." }
  $global:LASTEXITCODE = 0
}

function Sha256($path) { (Get-FileHash -Algorithm SHA256 -LiteralPath $path).Hash.ToLower() }

# Resumable download with curl.exe (part of Windows 10 1803+), checked by size and SHA-256 when known.
function Fetch($url, $dest, $size, $sha) {
  if (Test-Path -LiteralPath $dest) {
    $ok = (-not $size) -or ((Get-Item -LiteralPath $dest).Length -eq $size)
    if ($ok -and $sha) { $ok = (Sha256 $dest) -eq $sha.ToLower() }
    if ($ok) { return }
    Warn "$([IO.Path]::GetFileName($dest)) is incomplete or damaged; fetching it again."
    Remove-Item -LiteralPath $dest -Force
  }
  New-Item -ItemType Directory -Force (Split-Path -Parent $dest) | Out-Null
  $part = "$dest.part"
  for ($try = 1; $try -le 10; $try++) {
    & $Curl -fL --retry 5 --retry-delay 5 --connect-timeout 30 -C - -# -o $part $url
    if ($LASTEXITCODE -eq 0) { break }
    if ($LASTEXITCODE -eq 33) { Remove-Item -LiteralPath $part -Force -ErrorAction SilentlyContinue } # server refused resume
    Warn "Download interrupted (curl exit $LASTEXITCODE), retry $try of 10..."
    Start-Sleep -Seconds ([Math]::Min(60, 5 * $try))
  }
  if ($LASTEXITCODE -ne 0) { Fail "Could not download $url" }
  if ($size -and (Get-Item -LiteralPath $part).Length -ne $size) { Remove-Item -LiteralPath $part -Force; Fail "$url arrived with the wrong size. Run the installer again." }
  if ($sha -and (Sha256 $part) -ne $sha.ToLower()) { Remove-Item -LiteralPath $part -Force; Fail "$url failed its SHA-256 check. Run the installer again." }
  Move-Item -LiteralPath $part $dest -Force
}

# tar.exe (bsdtar, Windows 10 1803+) unpacks zips much faster than Expand-Archive.
function Unzip($zip, $dest) {
  New-Item -ItemType Directory -Force $dest | Out-Null
  & $Tar -xf $zip -C $dest
  if ($LASTEXITCODE -ne 0) { Expand-Archive -LiteralPath $zip -DestinationPath $dest -Force }
}

# A GitHub repository at an exact commit, without git.
function GitHubAt($repo, $rev, $dest, [switch]$Replace) {
  $stamp = Join-Path $dest ".openjutsu-rev"
  if ((Test-Path $stamp) -and ((Get-Content $stamp -Raw).Trim() -eq $rev)) { Note "ok   $repo"; return }
  $zip = Join-Path $Downloads (($repo -replace "/", "_") + "-$rev.zip")
  Note "get  $repo @ $($rev.Substring(0, 7))"
  Fetch "https://codeload.github.com/$repo/zip/$rev" $zip $null $null
  $tmp = Join-Path $Downloads "unpack"
  Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
  Unzip $zip $tmp
  $inner = Get-ChildItem $tmp -Directory | Select-Object -First 1
  if ((Test-Path $dest) -and $Replace) {
    # A custom-node pack holds no user data: swap the whole folder, so files the new revision dropped go too.
    Remove-Item -Recurse -Force $dest
    Move-Item $inner.FullName $dest
  } elseif (Test-Path $dest) {
    # ComfyUI itself: new files over old ones, keeping what the user added (models, outputs, settings).
    Robo $inner.FullName $dest
  } else {
    Move-Item $inner.FullName $dest
  }
  Set-Content -Path $stamp -Value $rev -NoNewline
  Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
}

# ---------------------------------------------------------------- checks
Step "Checking this PC"
if (-not [Environment]::Is64BitOperatingSystem) { Fail "OpenJutsuUpgrade needs 64-bit Windows." }
if (-not (Test-Path $Curl)) { Fail "curl.exe is missing. It ships with Windows 10 version 1803 and later; update Windows." }
if (-not (Test-Path $Tar)) { Fail "tar.exe is missing. It ships with Windows 10 version 1803 and later; update Windows." }
$smi = Get-Command nvidia-smi.exe -ErrorAction SilentlyContinue
if (-not $smi) {
  Warn "No NVIDIA driver found. OpenJutsuUpgrade renders on an NVIDIA GPU (12 GB VRAM or more). Install the driver from https://www.nvidia.com/drivers and run this again."
} else {
  $gpu = (& nvidia-smi.exe --query-gpu=name,driver_version,memory.total --format=csv,noheader,nounits | Select-Object -First 1) -split ",\s*"
  Note "GPU: $($gpu[0]), driver $($gpu[1]), $([Math]::Round([int]$gpu[2] / 1024)) GB"
  if ([int]($gpu[1].Split(".")[0]) -lt $M.minDriver) { Fail "PyTorch for CUDA 13.0 needs NVIDIA driver $($M.minDriver) or newer (this PC has $($gpu[1])). Update it from https://www.nvidia.com/drivers and run this again." }
  if ([int]$gpu[2] -lt 11500) { Warn "Less than 12 GB of VRAM: renders may run out of memory. Use 480p and short clips." }
}
$ram = [Math]::Round((Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory / 1GB)
Note "RAM: $ram GB"
if ($ram -lt 31) { Warn "Less than 32 GB of RAM: loading the models may swap heavily. Increase the Windows page file if ComfyUI closes while loading." }
$need = 12GB
if (-not $SkipModels) { foreach ($entry in $M.models) { if ($Models -contains $entry.group) { $need += $entry.size } } }
$drive = Get-PSDrive -Name ($Root.Substring(0, 1))
if ($drive.Free -lt $need) { Warn ("{0:N0} GB free on {1}:, the install needs up to {2:N0} GB." -f ($drive.Free / 1GB), $drive.Name, ($need / 1GB)) }

# ---------------------------------------------------------------- uv and Python
Step "Python $($M.python) (portable, via uv $($M.uv.version))"
$uv = Join-Path $Tools "uv\uv.exe"
if (-not (Test-Path $uv)) {
  $zip = Join-Path $Downloads "uv-$($M.uv.version).zip"
  Fetch $M.uv.url $zip $null $M.uv.sha256
  Unzip $zip (Join-Path $Tools "uv")
}
$env:UV_CACHE_DIR = Join-Path $Tools "uv-cache"
$env:UV_PYTHON_INSTALL_DIR = Join-Path $Tools "pythons"
$env:UV_PYTHON_INSTALL_REGISTRY = "0"
$env:UV_PYTHON_INSTALL_BIN = "0"
$env:UV_LINK_MODE = "copy"
$env:UV_HTTP_TIMEOUT = "300"
$PyDir = Join-Path $Tools "python"
$py = Join-Path $PyDir "python.exe"
if (-not (Test-Path $py)) {
  Run $uv python install $M.python --no-bin
  $found = Get-ChildItem $env:UV_PYTHON_INSTALL_DIR -Directory | Where-Object { $_.Name -like "cpython-$($M.python)-windows-x86_64*" } | Select-Object -First 1
  if (-not $found) { Fail "uv did not install Python $($M.python)." }
  Move-Item $found.FullName $PyDir
  Remove-Item -Recurse -Force $env:UV_PYTHON_INSTALL_DIR -ErrorAction SilentlyContinue
}
Note (& $py --version)

# ---------------------------------------------------------------- ComfyUI and packs
Step "ComfyUI $($M.comfyui.tag) and its custom nodes"
GitHubAt $M.comfyui.repo $M.comfyui.rev $Comfy
foreach ($p in $M.packs) { GitHubAt $p.repo $p.rev (Join-Path $Comfy "custom_nodes\$($p.folder)") -Replace }

# ---------------------------------------------------------------- Python packages
Step "Python packages (PyTorch CUDA 13.0, ComfyUI, packs, comfy-api-proxy)"
$lock = Join-Path $Here "requirements-lock.txt"
$stamp = Join-Path $PyDir ".openjutsu-lock"
$lockHash = Sha256 $lock
if (-not (Test-Path $stamp) -or (Get-Content $stamp -Raw).Trim() -ne $lockHash) {
  # Installed straight into the portable Python, not a venv, so the folder can be moved or copied to another PC.
  # The lock is a complete freeze of a working install, hence --no-deps: it also stops insightface's metadata from
  # adding the CPU-only onnxruntime, which would shadow onnxruntime-gpu.
  Run $uv pip install --python $py --break-system-packages --no-progress --no-deps -r $lock --extra-index-url $M.torchIndex --index-strategy unsafe-best-match
  Set-Content -Path $stamp -Value $lockHash -NoNewline
} else { Note "ok   packages match requirements-lock.txt" }
Run $py -I -c "import torch; print('    torch', torch.__version__, '| CUDA available:', torch.cuda.is_available())"

# FFmpeg for VideoHelperSuite and the context loop's assembly: the build imageio-ffmpeg ships, put on PATH by the launcher.
$ffDir = Join-Path $Tools "ffmpeg"
if (-not (Test-Path (Join-Path $ffDir "ffmpeg.exe"))) {
  $ff = (& $py -I -c "import imageio_ffmpeg; print(imageio_ffmpeg.get_ffmpeg_exe())").Trim()
  New-Item -ItemType Directory -Force $ffDir | Out-Null
  Copy-Item $ff (Join-Path $ffDir "ffmpeg.exe")
}

# ---------------------------------------------------------------- the app
Step "OpenJutsuUpgrade app (Node.js $($M.node.version))"
$NodeDir = Join-Path $Tools "node"
if (-not (Test-Path (Join-Path $NodeDir "node.exe"))) {
  $zip = Join-Path $Downloads "node-$($M.node.version).zip"
  Fetch $M.node.url $zip $null $M.node.sha256
  $tmp = Join-Path $Downloads "node-unpack"
  Unzip $zip $tmp
  Move-Item (Get-ChildItem $tmp -Directory | Select-Object -First 1).FullName $NodeDir
  Remove-Item -Recurse -Force $tmp
}
if ((Resolve-Path $Source).Path -ne (Join-Path (Resolve-Path $Root).Path "app")) {
  Robo $Source $AppDir /XD node_modules .next .git .venv-proxy
}
$env:PATH = "$NodeDir;$PyDir;$PyDir\Scripts;$ffDir;$env:PATH"
$env:NEXT_TELEMETRY_DISABLED = "1"
Push-Location $AppDir
try {
  if (-not (Test-Path ".env.local")) { Copy-Item ".env.example" ".env.local" }
  Run (Join-Path $NodeDir "npm.cmd") ci --no-audit --no-fund --loglevel=error
  Run (Join-Path $NodeDir "npm.cmd") run build
  Run $py -I patch_proxy.py
} finally { Pop-Location }

# ---------------------------------------------------------------- models
if (-not $SkipModels) {
  Step "Model files ($($Models -join ', '))"
  foreach ($entry in $M.models) {
    if ($Models -notcontains $entry.group) { continue }
    if ($entry.unzip) {
      # A pack of files its loader wants unpacked (InsightFace's buffalo_l).
      $dir = Join-Path $Comfy "models\$($entry.folder)"
      $mark = Join-Path $dir ".openjutsu-sha256"
      if ((Test-Path $mark) -and (Get-Content $mark -Raw).Trim() -eq $entry.sha256) { Note "ok   $($entry.folder)"; continue }
      $copied = $ModelSource -and (Test-Path (Join-Path $ModelSource "$($entry.folder)\.openjutsu-sha256"))
      if ($copied) { Robo (Join-Path $ModelSource $entry.folder) $dir; Note "copy $($entry.folder)"; continue }
      Note ("{0,-5} {1} ({2:N1} GB)" -f "pack", $entry.folder, ($entry.size / 1GB))
      $zip = Join-Path $Downloads $entry.name
      Fetch $entry.url $zip $entry.size $entry.sha256
      Unzip $zip $dir
      Set-Content -Path $mark -Value $entry.sha256 -NoNewline
      continue
    }
    $dest = Join-Path $Comfy "models\$($entry.folder)\$($entry.name)"
    if (-not (Test-Path -LiteralPath $dest) -and $ModelSource) {
      $from = Join-Path $ModelSource "$($entry.folder)\$($entry.name)"
      if ((Test-Path -LiteralPath $from) -and (Get-Item -LiteralPath $from).Length -eq $entry.size) {
        New-Item -ItemType Directory -Force (Split-Path -Parent $dest) | Out-Null
        try { New-Item -ItemType HardLink -Path $dest -Target $from | Out-Null; Note "link $($entry.folder)\$($entry.name)" }
        catch { Copy-Item -LiteralPath $from $dest; Note "copy $($entry.folder)\$($entry.name)" }
      }
    }
    Note ("{0,-5} {1}\{2} ({3:N1} GB)" -f "file", $entry.folder, $entry.name, ($entry.size / 1GB))
    Fetch $entry.url $dest $entry.size $entry.sha256
  }
}

# ---------------------------------------------------------------- launcher
Step "Launcher"
$launcher = Join-Path $Root "Start OpenJutsuUpgrade.bat"
Copy-Item (Join-Path $Here "Start OpenJutsuUpgrade.bat") $launcher -Force
if (-not $NoShortcut) {
  try {
    $shell = New-Object -ComObject WScript.Shell
    $link = $shell.CreateShortcut((Join-Path ([Environment]::GetFolderPath("Desktop")) "OpenJutsuUpgrade.lnk"))
    $link.TargetPath = $launcher
    $link.WorkingDirectory = $Root
    $link.Save()
    Note "Desktop shortcut created."
  } catch { Warn "Could not create the desktop shortcut: $_" }
}
Remove-Item -Recurse -Force (Join-Path $Downloads "unpack") -ErrorAction SilentlyContinue
# The wheels are installed; the cache is only a second copy. uv reports on stderr, which Windows PowerShell 5.1
# turns into a terminating error under $ErrorActionPreference = "Stop", so this one runs with errors not stopping.
$ErrorActionPreference = "Continue"
& $uv cache clean *> $null
$ErrorActionPreference = "Stop"

Write-Host ""
Write-Host "OpenJutsuUpgrade is installed in $Root" -ForegroundColor Green
Write-Host "Start it with the desktop shortcut or '$launcher'. The first job loads the models, which takes a few minutes."
try { Stop-Transcript | Out-Null } catch {}
