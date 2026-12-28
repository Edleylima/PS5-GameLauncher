# ============================================================
#  SISTEMA CONSOLE - 3) DESFAZER TUDO
#  Restaura EXATAMENTE o estado guardado antes da instalacao:
#  registro, barra de tarefas, servicos e tarefas agendadas.
#  Remove o atalho de emergencia. Nao apaga o ponto de
#  restauracao nem o registro do que foi feito.
# ============================================================

$ErrorActionPreference = 'Stop'

# --- Pede permissao de administrador (janela normal do Windows) ---
$identidade = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal  = New-Object Security.Principal.WindowsPrincipal($identidade)
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Write-Host 'Pedindo permissao de administrador... clica em Sim na janela do Windows.'
    Start-Process powershell.exe -Verb RunAs -ArgumentList @(
        '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$PSCommandPath`""
    )
    exit
}

$pastaEstado   = Join-Path $env:USERPROFILE 'SistemaConsole'
$arquivoEstado = Join-Path $pastaEstado 'estado-antes.json'
# Compatibilidade: a primeira versao do pacote guardava em SistemaConsoleEdley
if (-not (Test-Path $arquivoEstado)) {
    $pastaAntiga = Join-Path $env:USERPROFILE 'SistemaConsoleEdley'
    if (Test-Path (Join-Path $pastaAntiga 'estado-antes.json')) {
        $pastaEstado   = $pastaAntiga
        $arquivoEstado = Join-Path $pastaEstado 'estado-antes.json'
    }
}
$arquivoLog    = Join-Path $pastaEstado 'registro.txt'

function Registrar($mensagem) {
    $linha = '{0}  {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $mensagem
    if (Test-Path $pastaEstado) { Add-Content -Path $arquivoLog -Value $linha -Encoding UTF8 }
    Write-Host $mensagem
}

Write-Host ''
Write-Host '=== SISTEMA CONSOLE - DESFAZER TUDO ==='

if (-not (Test-Path $arquivoEstado)) {
    Write-Host ''
    Write-Host 'Nao achei o arquivo de estado guardado:'
    Write-Host "  $arquivoEstado"
    Write-Host 'Sem ele eu nao adivinho o que restaurar. Alternativa: usar o'
    Write-Host 'ponto de restauracao "Antes do Sistema Console" em'
    Write-Host 'Painel de Controle > Recuperacao > Abrir Restauracao do Sistema.'
    Read-Host 'Aperta Enter para fechar'
    exit
}

$confirma = Read-Host 'Desfazer tudo e voltar como era antes? Digita S e aperta Enter'
if ($confirma -ne 'S' -and $confirma -ne 's') {
    Write-Host 'Cancelado. Nada foi mexido.'
    Read-Host 'Aperta Enter para fechar'
    exit
}

$estado = Get-Content -Path $arquivoEstado -Raw -Encoding UTF8 | ConvertFrom-Json
Registrar "Desfazendo a partir do estado guardado em $($estado.CriadoEm)..."

# --- Registro: volta o valor antigo, ou remove se nao existia ---
foreach ($item in $estado.Registro) {
    if ($item.Existia) {
        if (-not (Test-Path $item.Path)) { New-Item -Path $item.Path -Force | Out-Null }
        New-ItemProperty -Path $item.Path -Name $item.Name -Value $item.Valor -PropertyType DWord -Force | Out-Null
        Registrar "Registro restaurado: $($item.Name) = $($item.Valor)"
    } else {
        Remove-ItemProperty -Path $item.Path -Name $item.Name -ErrorAction SilentlyContinue
        Registrar "Registro removido (nao existia antes): $($item.Name)"
    }
}

# --- Barra de tarefas: volta os bytes originais ---
if ($null -ne $estado.BarraTarefas) {
    $barra = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\StuckRects3'
    if (-not (Test-Path $barra)) { New-Item -Path $barra -Force | Out-Null }
    $bytes = [Convert]::FromBase64String($estado.BarraTarefas)
    Set-ItemProperty -Path $barra -Name 'Settings' -Value $bytes
    Registrar 'Barra de tarefas restaurada ao comportamento original.'
}

# --- Servicos: volta o tipo de inicio e religa se estava ligado ---
foreach ($item in $estado.Servicos) {
    $svc = Get-Service -Name $item.Name -ErrorAction SilentlyContinue
    if ($null -eq $svc) {
        Registrar "Servico $($item.Name) nao existe mais. Pulando."
        continue
    }
    if ($item.StartType -eq 'AutomaticDelayedStart') {
        Set-Service -Name $item.Name -StartupType Automatic
        & sc.exe config $item.Name start= delayed-auto | Out-Null
    } else {
        Set-Service -Name $item.Name -StartupType $item.StartType
    }
    Registrar "Servico restaurado: $($item.Name) (inicio: $($item.StartType))"
    if ($item.Status -eq 'Running' -and $item.StartType -ne 'Disabled') {
        Start-Service -Name $item.Name -ErrorAction SilentlyContinue
        Registrar "Servico religado: $($item.Name)"
    }
}

# --- Tarefas agendadas: volta ao estado original ---
foreach ($item in $estado.Tarefas) {
    $task = Get-ScheduledTask -TaskPath $item.Path -TaskName $item.Name -ErrorAction SilentlyContinue
    if ($null -eq $task) {
        Registrar "Tarefa $($item.Name) nao existe mais. Pulando."
        continue
    }
    if ($item.State -eq 'Disabled') {
        Disable-ScheduledTask -TaskPath $item.Path -TaskName $item.Name | Out-Null
    } else {
        Enable-ScheduledTask -TaskPath $item.Path -TaskName $item.Name | Out-Null
    }
    Registrar "Tarefa restaurada: $($item.Name) (estado: $($item.State))"
}

# --- Remove o atalho de emergencia ---
$atalhos = @(
    (Join-Path ([Environment]::GetFolderPath('Desktop')) 'Abrir Area de Trabalho (emergencia).lnk'),
    (Join-Path ([Environment]::GetFolderPath('Programs')) 'Abrir Area de Trabalho (emergencia).lnk')
)
foreach ($atalho in $atalhos) {
    if (Test-Path $atalho) {
        Remove-Item -Path $atalho -Force
        Registrar "Atalho removido: $atalho"
    }
}

# --- Arquiva o estado usado, para uma proxima instalacao guardar um novo ---
$arquivoUsado = Join-Path $pastaEstado ('estado-desfeito-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '.json')
Move-Item -Path $arquivoEstado -Destination $arquivoUsado -Force
Registrar "Estado arquivado em $arquivoUsado"

Write-Host ''
Write-Host '=== DESFEITO ==='
Write-Host 'Reinicia o PC uma vez para tudo voltar a aparecer como antes:'
Write-Host 'icones, barra de tarefas, busca, widgets e servicos de fundo.'
Registrar 'Desfazer concluido.'
Read-Host 'Aperta Enter para fechar'
