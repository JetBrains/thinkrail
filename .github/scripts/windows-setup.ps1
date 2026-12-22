$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

if (!$IsWindows -or [Runtime.InteropServices.RuntimeInformation]::ProcessArchitecture -ne 'X64') {
    throw 'Windows signing requires an x64 Windows runner.'
}
foreach ($name in @(
    'AZURE_CLIENT_ID', 'AZURE_TENANT_ID', 'AZURE_SUBSCRIPTION_ID',
    'ELECTROBUN_AZURE_SIGNING_ENDPOINT', 'ELECTROBUN_AZURE_SIGNING_ACCOUNT', 'ELECTROBUN_AZURE_SIGNING_PROFILE'
)) {
    $value = [Environment]::GetEnvironmentVariable($name)
    if ([string]::IsNullOrWhiteSpace($value) -or $value -match '[\r\n]') {
        throw "Missing or invalid $name"
    }
    if ($name.StartsWith('ELECTROBUN_')) {
        "$name=$value" >> $env:GITHUB_ENV
    }
}

$sdkBin = Join-Path ${env:ProgramFiles(x86)} 'Windows Kits\10\bin'
$signTool = Get-ChildItem -Path "$sdkBin\*\x64\signtool.exe" -File |
    Where-Object {
        $_.Directory.Parent.Name -match '^\d+\.\d+\.\d+\.\d+$' -and
            [version]$_.Directory.Parent.Name -ge [version]'10.0.22621.0'
    } |
    Sort-Object { [version]$_.Directory.Parent.Name } -Descending |
    Select-Object -First 1
if (!$signTool) { throw 'Missing x64 SignTool from Windows SDK 10.0.22621.0 or newer.' }

$dotnet = Join-Path $env:ProgramFiles 'dotnet'
$runtimes = & "$dotnet\dotnet.exe" --list-runtimes
if ($LASTEXITCODE -ne 0 -or !($runtimes -match '^Microsoft\.NETCore\.App 10\.0\.')) {
    throw 'Missing x64 .NET 10 runtime for the Artifact Signing client.'
}

$version = '1.0.151'
$sha256 = '35375A4BC4E1102DA729FC3D8D9925F774C3BAAE6B8B7FF6398D948CA9AB0D8A'
$package = 'microsoft.artifactsigning.client'
$root = Join-Path $env:RUNNER_TEMP "$package.$version"
Invoke-WebRequest "https://api.nuget.org/v3-flatcontainer/$package/$version/$package.$version.nupkg" -OutFile "$root.zip"
if ((Get-FileHash -LiteralPath "$root.zip" -Algorithm SHA256).Hash -ne $sha256) {
    throw 'Artifact Signing client SHA-256 mismatch.'
}
Expand-Archive -LiteralPath "$root.zip" -DestinationPath $root
$dlib = Get-Item -LiteralPath "$root\bin\x64\Azure.CodeSigning.Dlib.dll"
"DOTNET_ROOT=$dotnet" >> $env:GITHUB_ENV
"DOTNET_ROOT_X64=$dotnet" >> $env:GITHUB_ENV
"ELECTROBUN_WINDOWS_SIGNTOOL=$($signTool.FullName)" >> $env:GITHUB_ENV
"ELECTROBUN_WINDOWS_SIGNING_DLIB=$($dlib.FullName)" >> $env:GITHUB_ENV
