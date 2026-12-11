<#
.SYNOPSIS
    Creates a live trusted HTTPS link to your local SightPay server (port 5000)
    using Windows built-in OpenSSH + Serveo so you can send the link to any
    Android or iPhone and install SightPay as a standalone mobile app.
#>

Write-Host ""
Write-Host "=== SightPay Mobile App Share Link ===" -ForegroundColor Cyan
Write-Host "Starting fast HTTPS tunnel to http://127.0.0.1:5000 via serveo.net..." -ForegroundColor Green
Write-Host "Copy the generated https://*.serveousercontent.com link and send it to your phone!" -ForegroundColor Green
Write-Host "Press Ctrl+C to close the link when done." -ForegroundColor Gray
Write-Host ""

& ssh.exe -T -o StrictHostKeyChecking=accept-new -o ServerAliveInterval=30 -R 80:127.0.0.1:5000 serveo.net
