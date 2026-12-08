param([ValidateSet('test','experiments','benchmark','evaluate')][string]$Mode='test')
$ErrorActionPreference='Stop'
Set-Location $PSScriptRoot
if (!(Test-Path .env)) { Copy-Item .env.example .env }
New-Item -ItemType Directory -Force reports | Out-Null
$compose=@('compose','-p','documind-validation','-f','compose.yaml','-f','compose.test.yaml')
function DC { & docker @compose @args; if ($LASTEXITCODE -ne 0) { throw "Docker command failed: $args" } }
try {
  DC down -v --remove-orphans
  DC up -d --wait postgres redis
  DC build api
  DC run --rm -T api npm run migrate
  if ($Mode -eq 'test') { DC run --rm -T api npm run lint; DC run --rm -T api npm test; DC run --rm -T api npm run build }
  elseif ($Mode -eq 'experiments') { DC run --rm -T api npm run experiments }
  else {
    DC up -d --wait api worker
    if ($Mode -eq 'evaluate') { DC run --rm -T api npm run evaluate }
    else {
      DC run --rm -T api npm run benchmark
      try { DC run --rm -T api node scripts/k6-setup.js; DC run --rm -T k6 }
      finally { if (Test-Path reports/k6-credentials.json) { try { DC run --rm -T api node scripts/k6-cleanup.js } finally { Remove-Item reports/k6-credentials.json -ErrorAction SilentlyContinue } } }
    }
  }
} finally { & docker @compose down -v --remove-orphans }
