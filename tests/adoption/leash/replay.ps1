param([string]$Checkout, [switch]$Matched)

$ErrorActionPreference = 'Stop'
$commit = 'c1a5c58d2bd96c0f5d35042f71e6aa2cee26a7af'
$holderProtocolBlob = 'f0f95044ad3167a01fd25ff035050601c3e97560'
$matchedProtocolBlob = 'ffb5903b8ae0d09abbcc715223a86926a619a59a'

function Invoke-ForgeCases([string]$Contract, [string]$Test, [int]$Expected) {
    $output = forge test --root $Checkout --color never --match-contract $Contract --match-test $Test -vv
    $status = $LASTEXITCODE
    $output
    if ($status -ne 0 -or @($output -match '^\[PASS\] ').Count -ne $Expected) {
        throw "Expected $Expected passing tests for $Contract"
    }
}

function Copy-TrialTest([string]$Name) {
    $harness = Join-Path $PSScriptRoot $Name
    $test = Join-Path $Checkout "test/$Name"
    $harnessHash = (Get-FileHash $harness).Hash
    if (Test-Path -LiteralPath $test) {
        if ((Get-FileHash $test).Hash -ne $harnessHash) { throw 'The Leash test path already has different content' }
    } else {
        Copy-Item -LiteralPath $harness -Destination $test
    }
    Write-Output "$Name SHA256 $($harnessHash.ToLowerInvariant())"
}

function Install-DaiboonSources {
    $daiboon = '6e0e0e48a7314258463dc7e7749d149515d2710b'
    $repo = (Resolve-Path (Join-Path $PSScriptRoot '../../..')).Path
    $pins = [ordered]@{
        'contracts/src/IssuerVault.sol' = '86217fd735f7fe0b8450375c9f203da073ad4f9b'
        'contracts/src/MandateHook.sol' = '07342cc9ec5b8c69391908d84df43e98df1a9250'
        'contracts/src/OperatorRegistry.sol' = '955d140ff28da645dc849c9644eb37d60e517c0d'
        'contracts/src/ServiceEscrow.sol' = '6c725d82828d1c45b5ec1a99c16c2959dda35330'
        'contracts/src/TokenOps.sol' = '7a553fdce80a59633490435b7419dabd640e5723'
    }
    $destination = Join-Path $Checkout 'daiboon-trial'
    if (-not (Test-Path -LiteralPath $destination)) {
        if (Test-Path -LiteralPath (Join-Path $repo '.git')) {
            $archive = Join-Path $Checkout 'daiboon-trial.zip'
            $paths = @($pins.Keys)
            git -C $repo archive --format zip -o $archive $daiboon @paths
            if ($LASTEXITCODE -ne 0) { throw 'Could not extract the pinned Daiboon source from Git history' }
            Expand-Archive -LiteralPath $archive -DestinationPath $destination
        } else {
            New-Item -ItemType Directory -Path (Join-Path $destination 'contracts/src') -Force | Out-Null
            foreach ($path in $pins.Keys) {
                Copy-Item -LiteralPath (Join-Path $repo $path) -Destination (Join-Path $destination $path)
            }
        }
    }

    foreach ($path in $pins.Keys) {
        $actual = git hash-object --no-filters (Join-Path $destination $path)
        if ($LASTEXITCODE -ne 0 -or $actual -ne $pins[$path]) { throw "Unexpected source for $path" }
    }
    Write-Output "Daiboon commit $daiboon"
}

if (-not $Checkout) {
    $Checkout = Join-Path ([System.IO.Path]::GetTempPath()) ("daiboon-leash-" + [guid]::NewGuid())
    git clone https://github.com/minrawsjar/Leash.git $Checkout
    if ($LASTEXITCODE -ne 0) { throw 'Could not clone Leash' }
    git -C $Checkout checkout --detach $commit
    if ($LASTEXITCODE -ne 0) { throw 'Could not check out the pinned Leash commit' }
}

$head = git -C $Checkout rev-parse HEAD
if ($LASTEXITCODE -ne 0 -or $head -ne $commit) { throw 'Expected the pinned Leash commit' }
git -C $Checkout submodule update --init --recursive
if ($LASTEXITCODE -ne 0) { throw 'Could not initialize Leash dependencies' }
$changes = git -C $Checkout status --porcelain --untracked-files=no
if ($LASTEXITCODE -ne 0 -or $changes) { throw 'Expected unmodified Leash source and dependencies' }

Write-Output "Leash commit $head"
Copy-TrialTest 'LeashHolderService.t.sol'
Write-Output "Protocol Git blob $holderProtocolBlob"
Write-Output 'Pinned dependencies'
git -C $Checkout submodule status --recursive
if ($LASTEXITCODE -ne 0) { throw 'Could not read Leash dependency pins' }
forge --version
if ($LASTEXITCODE -ne 0) { throw 'Could not read the Forge version' }
Invoke-ForgeCases '^LeashHolderService$' '^testService_' 3
Invoke-ForgeCases '^LeashTest$' '^test_(settle_cleanEpochPaysExactShare|pace_sellingAheadOfGlidePathIsOutOfCompliance|checkpoint_keeperBooksOutStretchWithinOneIntervalPerEdge|rebalance_followsSustainedMove|settle_breachSlashesBondAndFiresManager)\(\)$' 5

if ($Matched) {
    Install-DaiboonSources
    Copy-TrialTest 'LeashMatchedService.t.sol'
    Write-Output "Matched protocol Git blob $matchedProtocolBlob"
    Invoke-ForgeCases '^LeashMatchedService$' '^testMatched_' 1
}
