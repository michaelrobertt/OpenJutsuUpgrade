<#
  Publishes a GitHub release with the one-file installer. Run from the repo after pushing the tag's commit.
  Usage: release.ps1 -Tag v1.0.0 [-Repo owner/OpenJutsuUpgrade] [-Notes file.md]
#>
param(
  [Parameter(Mandatory = $true)][string]$Tag,
  [string]$Repo = "",
  [string]$Notes = ""
)
$ErrorActionPreference = "Stop"
$gh = (Get-Command gh.exe -ErrorAction SilentlyContinue).Source
if (-not $gh) { $gh = Get-ChildItem "$env:LOCALAPPDATA\Microsoft\WinGet\Packages" -Filter gh.exe -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty FullName }
if (-not $gh) { throw "GitHub CLI (gh) not found." }
if (-not $Repo) { $Repo = (& $gh repo view --json nameWithOwner -q .nameWithOwner).Trim() }

$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$dist = Join-Path (Split-Path -Parent $here) "dist"
New-Item -ItemType Directory -Force $dist | Out-Null
$setup = Join-Path $dist "OpenJutsuUpgrade-Setup.bat"
# CRLF line endings: cmd.exe misreads labels in LF-only batch files.
((Get-Content (Join-Path $here "OpenJutsuUpgrade-Setup.bat") -Raw) -replace "__REPO__", $Repo -replace "__TAG__", $Tag) -replace "`r?`n", "`r`n" |
  Set-Content -Path $setup -NoNewline -Encoding ASCII

$ghArgs = @("release", "create", $Tag, $setup, "--repo", $Repo, "--title", "OpenJutsuUpgrade $Tag")
if ($Notes) { $ghArgs += @("--notes-file", $Notes) } else { $ghArgs += "--generate-notes" }
& $gh @ghArgs
if ($LASTEXITCODE -ne 0) { throw "gh release create failed." }
Write-Host "Released $Tag on https://github.com/$Repo/releases/tag/$Tag" -ForegroundColor Green
