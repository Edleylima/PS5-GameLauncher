# ============================================================
#  SISTEMA CONSOLE - 2) EMERGENCIA: ABRIR AREA DE TRABALHO
#  Volta a mostrar icones e barra de tarefas na hora, sem desfazer
#  o resto. Para voltar ao modo console, rode o
#  1-Instalar-Sistema-Console.bat de novo.
#  Para desfazer TUDO como era antes: 3-Desfazer-Tudo.bat
#  Nao precisa de permissao de administrador.
# ============================================================

param([string]$Resultado)

$ErrorActionPreference = 'Continue'
# --- Sem teclado: quem confirma e o launcher, com o controle. ---
# Este script nunca pede para digitar nada. O resultado volta para o
# launcher num arquivo JSON (status/mensagem/proximo passo), e qualquer
# erro tambem volta por ele, sem janela azul esperando Enter.
function Escrever-Resultado($status, $mensagem, $proximo) {
    if ($Resultado) {
        [ordered]@{ status = $status; mensagem = $mensagem; proximo = $proximo } |
            ConvertTo-Json | Set-Content -Path $Resultado -Encoding UTF8
    }
}
trap {
    Escrever-Resultado 'erro' ("Deu erro: " + $_.Exception.Message) 'Nada mais foi mexido depois do erro. Tenta de novo pela aba Sistema console; se algo tiver mudado, usa Desfazer tudo.'
    exit 1
}


Write-Host 'Voltando para a area de trabalho do Windows...'

# Mostra os icones de novo
$advanced = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\Advanced'
if (-not (Test-Path $advanced)) { New-Item -Path $advanced -Force | Out-Null }
New-ItemProperty -Path $advanced -Name 'HideIcons' -Value 0 -PropertyType DWord -Force | Out-Null

# Barra de tarefas visivel (byte 8 dos Settings: 2 = mostrar)
$barra = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\StuckRects3'
if (Test-Path $barra) {
    $settings = (Get-ItemProperty -Path $barra -ErrorAction SilentlyContinue).Settings
    if ($null -ne $settings -and $settings.Length -gt 8) {
        $bytes = [byte[]]$settings
        $bytes[8] = 2
        Set-ItemProperty -Path $barra -Name 'Settings' -Value $bytes
    }
}

# Se o Explorer nao estiver rodando, liga ele (e ele que desenha
# a area de trabalho e a barra de tarefas)
if (-not (Get-Process -Name explorer -ErrorAction SilentlyContinue)) {
    Start-Process explorer.exe
    Start-Sleep -Seconds 2
}

# Abre a pasta da area de trabalho para tu ver que voltou
Start-Process explorer.exe -ArgumentList ('"' + [Environment]::GetFolderPath('Desktop') + '"')

Escrever-Resultado 'ok' 'Area de trabalho de volta: icones e barra de tarefas aparecendo, sem desfazer o modo console.' 'Para esconder de novo, usa Ligar o modo console de novo aqui na aba, ou reinicia o PC.'
exit 0
