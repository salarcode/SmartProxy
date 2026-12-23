# Copy this file to secrets.ps1 (same folder) and fill in the values.
# secrets.ps1 is git-ignored, never commit real credentials.
# Only the stores passed to publish.ps1 -Stores need their values.

# Firefox (listed and unlisted)
$env:AMO_JWT_ISSUER    = ''
$env:AMO_JWT_SECRET    = ''

# Chrome Web Store
$env:CWS_CLIENT_ID     = ''
$env:CWS_CLIENT_SECRET = ''
$env:CWS_REFRESH_TOKEN = ''
# $env:CWS_ITEM_ID     = ''   # optional, defaults to the SmartProxy item

# Edge Add-ons
$env:EDGE_CLIENT_ID    = ''
$env:EDGE_API_KEY      = ''
$env:EDGE_PRODUCT_ID   = ''
