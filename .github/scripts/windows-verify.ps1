param(
    [Parameter(Mandatory)][string]$Cli,
    [Parameter(Mandatory)][string]$Installer,
    [Parameter(Mandatory)][string]$Archive
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

function Test-PE([string]$Path) {
    $reader = [IO.BinaryReader]::new([IO.File]::OpenRead($Path))
    try {
        $stream = $reader.BaseStream
        if ($stream.Length -lt 64 -or $reader.ReadUInt16() -ne 0x5A4D) { return $false } # MZ
        $stream.Position = 0x3C
        $stream.Position = $reader.ReadUInt32()
        return $stream.Position + 24 -le $stream.Length -and $reader.ReadUInt32() -eq 0x4550 # PE\0\0
    } finally {
        $reader.Dispose()
    }
}

function Assert-Signed([string]$Path, [string]$Name) {
    Write-Host "Checking Authenticode: $Name"
    # /tw reports a missing timestamp as a warning (also a nonzero exit).
    & $env:ELECTROBUN_WINDOWS_SIGNTOOL verify /pa /all /tw /q $Path
    if ($LASTEXITCODE -ne 0) { throw "SignTool verification failed: $Name" }
    $signature = Get-AuthenticodeSignature -LiteralPath $Path
    if ($signature.Status -ne 'Valid' -or $signature.SignatureType -ne 'Authenticode' -or
        !$signature.TimeStamperCertificate -or
        $signature.SignerCertificate.GetNameInfo('SimpleName', $false) -cne 'JetMinds UK Hub Limited' -or
        $signature.SignerCertificate.Subject -cnotmatch '(^|, )O=JetMinds UK Hub Limited(,|$)') {
        throw "Expected a trusted, timestamped JetMinds UK Hub Limited signature: $Name"
    }
}

function Assert-Installer([string]$ZipPath, [string]$ArchivePath, [string]$Work) {
    $zip = [IO.Compression.ZipFile]::OpenRead($ZipPath)
    try {
        $setup = @($zip.Entries | Where-Object FullName -like '*.exe')
        $payload = @($zip.Entries | Where-Object FullName -like '*.tar.zst')
        if ($setup.Count -ne 1 -or $setup[0].FullName -cnotmatch '^ThinkRail-Setup(-canary)?\.exe$') {
            throw 'Expected a single root ThinkRail setup executable in the installer ZIP.'
        }
        $stem = [IO.Path]::GetFileNameWithoutExtension($setup[0].FullName)
        if ($payload.Count -ne 1 -or $payload[0].FullName.Replace('\', '/') -cne ".installer/$stem.tar.zst") {
            throw "Expected a single .installer/$stem.tar.zst in the installer ZIP."
        }
        $allowed = @("$stem.exe", '.installer/', ".installer/$stem.metadata.json", ".installer/$stem.tar.zst")
        foreach ($entry in $zip.Entries) {
            if ($entry.FullName.Replace('\', '/') -cnotin $allowed) {
                throw "Unexpected Windows installer entry: $($entry.FullName)"
            }
        }
        $stream = $payload[0].Open()
        try {
            $hash = (Get-FileHash -InputStream $stream -Algorithm SHA256).Hash
        } finally {
            $stream.Dispose()
        }
        if ($hash -ne (Get-FileHash -LiteralPath $ArchivePath -Algorithm SHA256).Hash) {
            throw 'Windows installer payload differs from the update archive.'
        }
        $path = Join-Path $Work 'setup.exe'
        [IO.Compression.ZipFileExtensions]::ExtractToFile($setup[0], $path)
        Assert-Signed $path $setup[0].FullName
    } finally {
        $zip.Dispose()
    }
}

function Assert-Payload([string]$ArchivePath, [string]$Work) {
    $tar = Join-Path $Work 'payload.tar'
    & zstd -q -d $ArchivePath -o $tar
    if ($LASTEXITCODE -ne 0) { throw 'Failed to decompress the Windows update archive.' }

    $required = @('bin/launcher.exe', 'bin/bun.exe', 'Resources/uninstall')
    $reader = [System.Formats.Tar.TarReader]::new([IO.File]::OpenRead($tar))
    try {
        $root = $reader.GetNextEntry()
        if (!$root -or $root.EntryType -ne 'Directory' -or $root.Name -notmatch '^[^/:\\]+/?$') {
            throw 'Expected a single top-level Windows bundle directory.'
        }
        $prefix = $root.Name.TrimEnd('/') + '/'
        $index = 0
        while ($entry = $reader.GetNextEntry()) {
            if (!$entry.Name.StartsWith($prefix) -or $entry.Name -match '(^|/)\.\.?(/|$)|[\\:]') {
                throw "Invalid Windows bundle path: $($entry.Name)"
            }
            if ($entry.EntryType -eq 'Directory') { continue }
            if ($entry.EntryType -notin 'RegularFile', 'V7RegularFile') {
                throw "Unexpected Windows bundle member: $($entry.Name)"
            }
            # Extensionless PEs need an .exe suffix for Windows' PE signature provider.
            $path = Join-Path $Work "$index.exe"
            $entry.ExtractToFile($path, $false)
            if (Test-PE $path) {
                $name = $entry.Name.Substring($prefix.Length)
                Assert-Signed $path $name
                $required = @($required -ne $name)
            }
            Remove-Item -LiteralPath $path
            $index++
        }
        if ($required.Count) { throw "Missing required Windows PE files: $required" }
    } finally {
        $reader.Dispose()
    }
}

$work = [IO.Directory]::CreateTempSubdirectory('windows-verify-')
try {
    $archivePath = (Get-Item -LiteralPath $Archive).FullName
    Assert-Signed (Get-Item -LiteralPath $Cli).FullName $Cli
    Assert-Installer (Get-Item -LiteralPath $Installer).FullName $archivePath $work.FullName
    Assert-Payload $archivePath $work.FullName
} finally {
    $work.Delete($true)
}
