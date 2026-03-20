Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$repoRoot = Resolve-Path (Join-Path $PSScriptRoot "..")
$androidRoot = Join-Path $repoRoot "android"
$keystorePath = Join-Path $androidRoot "app\\upload-keystore.jks"
$keyPropertiesPath = Join-Path $androidRoot "key.properties"

if (Test-Path $keystorePath) {
  Write-Host "Keystore already exists: $keystorePath"
} else {
  New-Item -ItemType Directory -Force -Path (Split-Path $keystorePath) | Out-Null
  Write-Host "Generating upload keystore at: $keystorePath"
  Write-Host "keytool will prompt you for passwords and certificate details."

  & keytool -genkeypair `
    -v `
    -keystore $keystorePath `
    -alias upload `
    -keyalg RSA `
    -keysize 2048 `
    -validity 10000
}

if (Test-Path $keyPropertiesPath) {
  Write-Host "key.properties already exists: $keyPropertiesPath"
  Write-Host "Not overwriting it."
  exit 0
}

Write-Host ""
Write-Host "Creating template android/key.properties (DO NOT COMMIT THIS FILE)."
Write-Host "You'll be prompted to enter the same passwords you used in keytool."
Write-Host ""

$storePasswordSecure = Read-Host "Keystore password (storePassword)" -AsSecureString
$keyPasswordSecure = Read-Host "Key password (keyPassword)" -AsSecureString

$storePasswordPtr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($storePasswordSecure)
$keyPasswordPtr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($keyPasswordSecure)
try {
  $storePassword = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($storePasswordPtr)
  $keyPassword = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($keyPasswordPtr)
} finally {
  if ($storePasswordPtr -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($storePasswordPtr) }
  if ($keyPasswordPtr -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($keyPasswordPtr) }
}

@"
storeFile=upload-keystore.jks
storePassword=$storePassword
keyPassword=$keyPassword
keyAlias=upload
"@ | ForEach-Object { $_ } | Set-Content -Path $keyPropertiesPath -Encoding utf8NoBOM -NoNewline

Write-Host "Wrote: $keyPropertiesPath"
Write-Host "Keystore: $keystorePath"
