param([Parameter(Mandatory)][string]$Path)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$cli = Get-Item -LiteralPath $Path
$metadata = New-TemporaryFile
try {
    @{
        Endpoint = $env:ELECTROBUN_AZURE_SIGNING_ENDPOINT
        CodeSigningAccountName = $env:ELECTROBUN_AZURE_SIGNING_ACCOUNT
        CertificateProfileName = $env:ELECTROBUN_AZURE_SIGNING_PROFILE
    } | ConvertTo-Json | Set-Content -LiteralPath $metadata.FullName -Encoding utf8NoBOM

    & $env:ELECTROBUN_WINDOWS_SIGNTOOL sign /fd SHA256 /tr http://timestamp.acs.microsoft.com /td SHA256 `
        /dlib $env:ELECTROBUN_WINDOWS_SIGNING_DLIB /dmdf $metadata.FullName $cli.FullName
    if ($LASTEXITCODE -ne 0) { throw "SignTool could not sign $Path" }
} finally {
    Remove-Item -LiteralPath $metadata.FullName
}
