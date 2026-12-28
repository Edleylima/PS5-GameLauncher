# ============================================================
#  SISTEMA CONSOLE - 1) INSTALAR
#  Windows 11 enxuto por baixo, launcher PS5 como tela principal.
#
#  O que este script faz (e SO isso):
#   - Cria um ponto de restauracao antes de mexer em qualquer coisa.
#   - Guarda o estado atual num arquivo, para o "Desfazer" ser exato.
#   - Esconde icones da area de trabalho e deixa a barra de tarefas
#     escondida sozinha (o AnyFSE/Xbox mode continua igual).
#   - Tira da barra: busca, widgets, chat e Copilot.
#   - Desliga sugestoes/anuncios do Windows e instalacao silenciosa
#     de apps sugeridos.
#   - Desliga 6 servicos de fundo seguros, um a um (lista abaixo).
#   - Desliga 4 tarefas agendadas de telemetria (lista abaixo).
#   - Cria o atalho de emergencia "Abrir Area de Trabalho".
#
#  O que ele NAO faz:
#   - Nao troca o shell do Windows (isso quebraria o Xbox mode).
#   - Nao mexe em anti-cheat, Steam, Epic, DS4Windows, RTSS,
#     drivers, rede nem no launcher.
#   - Nao desinstala nada. Nao apaga arquivo nenhum.
#   - Nao pede senha nem segredo (so o "Sim" normal do Windows
#     pedindo permissao de administrador, confirmavel com o controle).
#   - Nao pede para digitar nada: a confirmacao e no launcher.
#
#  Para voltar tudo como hoje: rode o 3-Desfazer-Tudo.bat
# ============================================================

param([switch]$SemPontoNovo, [string]$Resultado)

$ErrorActionPreference = 'Stop'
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


# --- Pede permissao de administrador (janela normal do Windows) ---
$identidade = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal  = New-Object Security.Principal.WindowsPrincipal($identidade)
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    $argumentos = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden',
        '-File', "`"$PSCommandPath`"")
    if ($SemPontoNovo) { $argumentos += '-SemPontoNovo' }
    if ($Resultado) { $argumentos += @('-Resultado', "`"$Resultado`"") }
    $elevado = Start-Process powershell.exe -Verb RunAs -WindowStyle Hidden -Wait -PassThru -ArgumentList $argumentos
    exit $elevado.ExitCode
}

# --- Pastas de estado e registro ---
$pastaEstado = Join-Path $env:USERPROFILE 'SistemaConsole'
New-Item -ItemType Directory -Path $pastaEstado -Force | Out-Null
$arquivoEstado = Join-Path $pastaEstado 'estado-antes.json'
$arquivoLog    = Join-Path $pastaEstado 'registro.txt'

function Registrar($mensagem) {
    $linha = '{0}  {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $mensagem
    Add-Content -Path $arquivoLog -Value $linha -Encoding UTF8
    Write-Host $mensagem
}

Registrar '=== SISTEMA CONSOLE - INSTALAR ==='

# --- 1) Ponto de restauracao PRIMEIRO ---
# Se nao der para criar, o script para SEM mexer em nada e avisa o
# launcher (status sem-ponto): la, com o controle, a pessoa escolhe
# continuar mesmo assim (roda de novo com -SemPontoNovo) ou parar.
if ($SemPontoNovo) {
    Registrar 'Continuando sem ponto de restauracao novo, como confirmado no launcher.'
} else {
    Registrar 'Criando ponto de restauracao...'
    try {
        Enable-ComputerRestore -Drive 'C:\' -ErrorAction SilentlyContinue
        Checkpoint-Computer -Description 'Antes do Sistema Console' -RestorePointType 'MODIFY_SETTINGS'
        Registrar 'Ponto de restauracao criado.'
    } catch {
        Registrar "Nao consegui criar o ponto de restauracao: $($_.Exception.Message)"
        Escrever-Resultado 'sem-ponto' 'Nao consegui criar o ponto de restauracao. Motivo comum: ja foi criado um nas ultimas 24 horas, ou a Protecao do Sistema esta desligada para o disco C:. Nada foi mexido ainda.' 'Voce pode continuar mesmo assim, sem ponto novo, ou parar aqui. Parar nao mexe em nada.'
        exit 2
    }
}

# --- Listas exatas do que muda ---
# Registro: caminho, nome, valor novo
$mudancasRegistro = @(
    # Esconde os icones da area de trabalho
    @{ Path='HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\Advanced'; Name='HideIcons'; Value=1 },
    # Tira botoes da barra de tarefas: Visao de Tarefas, Widgets, Chat, Copilot
    @{ Path='HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\Advanced'; Name='ShowTaskViewButton'; Value=0 },
    @{ Path='HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\Advanced'; Name='TaskbarDa'; Value=0 },
    @{ Path='HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\Advanced'; Name='TaskbarMn'; Value=0 },
    @{ Path='HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\Advanced'; Name='ShowCopilotButton'; Value=0 },
    # Tira a caixa de busca da barra (a busca continua existindo no menu Iniciar)
    @{ Path='HKCU:\Software\Microsoft\Windows\CurrentVersion\Search'; Name='SearchboxTaskbarMode'; Value=0 },
    # Desliga sugestoes/anuncios e instalacao silenciosa de apps sugeridos
    @{ Path='HKCU:\Software\Microsoft\Windows\CurrentVersion\ContentDeliveryManager'; Name='SilentInstalledAppsEnabled'; Value=0 },
    @{ Path='HKCU:\Software\Microsoft\Windows\CurrentVersion\ContentDeliveryManager'; Name='SystemPaneSuggestionsEnabled'; Value=0 },
    @{ Path='HKCU:\Software\Microsoft\Windows\CurrentVersion\ContentDeliveryManager'; Name='SoftLandingEnabled'; Value=0 },
    @{ Path='HKCU:\Software\Microsoft\Windows\CurrentVersion\ContentDeliveryManager'; Name='SubscribedContent-338393Enabled'; Value=0 },
    @{ Path='HKCU:\Software\Microsoft\Windows\CurrentVersion\ContentDeliveryManager'; Name='SubscribedContent-353694Enabled'; Value=0 },
    @{ Path='HKCU:\Software\Microsoft\Windows\CurrentVersion\ContentDeliveryManager'; Name='SubscribedContent-353696Enabled'; Value=0 },
    # Impede o Windows de instalar apps de consumidor sugeridos sozinho
    @{ Path='HKLM:\SOFTWARE\Policies\Microsoft\Windows\CloudContent'; Name='DisableWindowsConsumerFeatures'; Value=1 },
    # Telemetria no minimo que o Windows 11 Home aceita (1 = basico)
    @{ Path='HKLM:\SOFTWARE\Policies\Microsoft\Windows\DataCollection'; Name='AllowTelemetry'; Value=1 }
)

# Servicos de fundo seguros, um a um. NENHUM outro servico e tocado.
$servicos = @(
    'DiagTrack',        # telemetria (Connected User Experiences and Telemetry)
    'dmwappushservice', # push de telemetria WAP
    'RetailDemo',       # modo demonstracao de loja (inutil em casa)
    'MapsBroker',       # mapas offline baixados
    'Fax',              # fax
    'SysMain'           # pre-carrega apps na memoria (pesa CPU/disco)
)

# Tarefas agendadas de telemetria/compatibilidade
$tarefas = @(
    @{ Path='\Microsoft\Windows\Customer Experience Improvement Program\'; Name='Consolidator' },
    @{ Path='\Microsoft\Windows\Customer Experience Improvement Program\'; Name='UsbCeip' },
    @{ Path='\Microsoft\Windows\Application Experience\'; Name='Microsoft Compatibility Appraiser' },
    @{ Path='\Microsoft\Windows\Application Experience\'; Name='ProgramDataUpdater' }
)

# --- 2) Guarda o estado atual (so na primeira vez, para o desfazer ser exato) ---
if (Test-Path $arquivoEstado) {
    Registrar 'Estado original ja guardado de uma instalacao anterior. Mantendo ele.'
} else {
    $estado = [ordered]@{
        CriadoEm  = (Get-Date -Format 'yyyy-MM-dd HH:mm:ss')
        Registro  = @()
        BarraTarefas = $null
        Servicos  = @()
        Tarefas   = @()
    }
    foreach ($m in $mudancasRegistro) {
        $existe = $false; $valorAtual = $null
        if (Test-Path $m.Path) {
            $props = Get-ItemProperty -Path $m.Path -ErrorAction SilentlyContinue
            if ($null -ne $props -and $null -ne $props.PSObject.Properties[$m.Name]) {
                $existe = $true
                $valorAtual = $props.($m.Name)
            }
        }
        $estado.Registro += [ordered]@{
            Path = $m.Path; Name = $m.Name; Existia = $existe; Valor = $valorAtual
        }
    }
    # Barra de tarefas escondida sozinha: guarda os bytes originais
    $caminhoBarra = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\StuckRects3'
    if (Test-Path $caminhoBarra) {
        $settings = (Get-ItemProperty -Path $caminhoBarra -ErrorAction SilentlyContinue).Settings
        if ($null -ne $settings) {
            $estado.BarraTarefas = [Convert]::ToBase64String([byte[]]$settings)
        }
    }
    foreach ($nome in $servicos) {
        $svc = Get-Service -Name $nome -ErrorAction SilentlyContinue
        if ($null -ne $svc) {
            $estado.Servicos += [ordered]@{
                Name = $nome; StartType = [string]$svc.StartType; Status = [string]$svc.Status
            }
        }
    }
    foreach ($t in $tarefas) {
        $task = Get-ScheduledTask -TaskPath $t.Path -TaskName $t.Name -ErrorAction SilentlyContinue
        if ($null -ne $task) {
            $estado.Tarefas += [ordered]@{
                Path = $t.Path; Name = $t.Name; State = [string]$task.State
            }
        }
    }
    $estado | ConvertTo-Json -Depth 5 | Set-Content -Path $arquivoEstado -Encoding UTF8
    Registrar "Estado atual guardado em $arquivoEstado"
}

# --- 3) Aplica as mudancas de registro ---
foreach ($m in $mudancasRegistro) {
    if (-not (Test-Path $m.Path)) { New-Item -Path $m.Path -Force | Out-Null }
    New-ItemProperty -Path $m.Path -Name $m.Name -Value $m.Value -PropertyType DWord -Force | Out-Null
    Registrar "Registro: $($m.Name) = $($m.Value)"
}

# Barra de tarefas escondida sozinha (byte 8 dos Settings: 3 = esconder, 2 = mostrar)
$caminhoBarra = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\StuckRects3'
if (Test-Path $caminhoBarra) {
    $settings = (Get-ItemProperty -Path $caminhoBarra -ErrorAction SilentlyContinue).Settings
    if ($null -ne $settings -and $settings.Length -gt 8) {
        $bytes = [byte[]]$settings
        $bytes[8] = 3
        Set-ItemProperty -Path $caminhoBarra -Name 'Settings' -Value $bytes
        Registrar 'Barra de tarefas: esconder automaticamente.'
    }
}

# --- 4) Desliga os servicos listados ---
foreach ($nome in $servicos) {
    $svc = Get-Service -Name $nome -ErrorAction SilentlyContinue
    if ($null -eq $svc) {
        Registrar "Servico $nome nao existe neste PC. Pulando."
        continue
    }
    Stop-Service -Name $nome -Force -ErrorAction SilentlyContinue
    Set-Service -Name $nome -StartupType Disabled
    Registrar "Servico desligado: $nome"
}

# --- 5) Desliga as tarefas de telemetria listadas ---
foreach ($t in $tarefas) {
    $task = Get-ScheduledTask -TaskPath $t.Path -TaskName $t.Name -ErrorAction SilentlyContinue
    if ($null -eq $task) {
        Registrar "Tarefa $($t.Name) nao existe neste PC. Pulando."
        continue
    }
    Disable-ScheduledTask -TaskPath $t.Path -TaskName $t.Name | Out-Null
    Registrar "Tarefa desligada: $($t.Name)"
}

# --- 6) Atalho de emergencia na area de trabalho e no menu Iniciar ---
$batEmergencia = Join-Path $PSScriptRoot '2-Abrir-Area-de-Trabalho.bat'
if (Test-Path $batEmergencia) {
    $shell = New-Object -ComObject WScript.Shell
    $destinos = @(
        (Join-Path ([Environment]::GetFolderPath('Desktop')) 'Abrir Area de Trabalho (emergencia).lnk'),
        (Join-Path ([Environment]::GetFolderPath('Programs')) 'Abrir Area de Trabalho (emergencia).lnk')
    )
    foreach ($destino in $destinos) {
        $atalho = $shell.CreateShortcut($destino)
        $atalho.TargetPath = $batEmergencia
        $atalho.WorkingDirectory = $PSScriptRoot
        $atalho.Description = 'Volta para a area de trabalho do Windows'
        $atalho.Save()
    }
    Registrar 'Atalho de emergencia criado (area de trabalho e menu Iniciar).'
} else {
    Registrar 'AVISO: nao achei o 2-Abrir-Area-de-Trabalho.bat do lado deste script. Atalho nao criado.'
}

Registrar 'Instalacao do Sistema Console concluida.'
Escrever-Resultado 'ok' 'Modo console ligado: icones escondidos, barra de tarefas se escondendo sozinha e menos coisa de fundo.' 'Reinicia o PC uma vez. Ao ligar, ele cai no launcher como tela principal, igual hoje. Confere: toque no PS abre o menu rapido, segurar PS abre o Xbox e um jogo abre normal. Se algo sair diferente, usa Desfazer tudo aqui na aba.'
exit 0
