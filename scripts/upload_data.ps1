# Uploads public/data to Cloudflare R2, where the live site loads it from.
#
# Each file is gzipped and stored with Content-Encoding: gzip, so browsers download the
# small copy and unzip it themselves. Files go into a folder named by -Version and are
# cached for a year, so after changing the data, upload to a new folder and point
# VITE_DATA_URL in .github/workflows/deploy-pages.yml at it.
#
# lots.bin, addresses.bin and streets.bin go up as they are: their tiles and blocks are already compressed,
# and the app asks for byte ranges of them, which wouldn't line up with gzipped copies.
#
# Needs a one-time `npx wrangler login`. Run from the repo root:
#   .\scripts\upload_data.ps1 -Bucket la-parcels-data -Version 2026-12

param(
  [Parameter(Mandatory = $true)][string]$Bucket,
  [Parameter(Mandatory = $true)][string]$Version
)

$ErrorActionPreference = "Stop"
$env:WRANGLER_HIDE_BANNER = "true"  # it prints as an error, which would stop the script

$types = @{ ".bin" = "application/octet-stream"; ".json" = "application/json"; ".webp" = "image/webp"; ".png" = "image/png" }
$source = Join-Path $PSScriptRoot "..\public\data"
$staging = Join-Path ([System.IO.Path]::GetTempPath()) "la-parcels-upload"
New-Item -ItemType Directory -Force $staging | Out-Null

foreach ($file in Get-ChildItem $source -File) {
  $type = $types[$file.Extension]
  if (-not $type) { throw "No content type for $($file.Name)" }

  if ($file.Name -in "lots.bin", "addresses.bin", "streets.bin") {
    $size = [math]::Round($file.Length / 1MB, 1)
    Write-Host "Uploading $($file.Name) ($size MB, as it is) to $Bucket/$Version/"
    npx wrangler r2 object put "$Bucket/$Version/$($file.Name)" --file $file.FullName --remote `
      --content-type $type --cache-control "public, max-age=31536000, immutable"
    if ($LASTEXITCODE -ne 0) { throw "Upload of $($file.Name) failed" }
    continue
  }

  $zipped = Join-Path $staging "$($file.Name).gz"
  $reader = [System.IO.File]::OpenRead($file.FullName)
  $output = [System.IO.File]::Create($zipped)
  $gzip = New-Object System.IO.Compression.GZipStream($output, [System.IO.Compression.CompressionLevel]::Optimal)
  try { $reader.CopyTo($gzip) } finally { $gzip.Dispose(); $output.Dispose(); $reader.Dispose() }

  $size = [math]::Round((Get-Item $zipped).Length / 1MB, 1)
  Write-Host "Uploading $($file.Name) ($size MB gzipped) to $Bucket/$Version/"
  npx wrangler r2 object put "$Bucket/$Version/$($file.Name)" --file $zipped --remote `
    --content-type $type --content-encoding gzip --cache-control "public, max-age=31536000, immutable"
  if ($LASTEXITCODE -ne 0) { throw "Upload of $($file.Name) failed" }
}

Remove-Item -Recurse -Force $staging
Write-Host "Done. Point VITE_DATA_URL at the bucket's domain plus /$Version/"
