$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
$A = [Windows.Automation.AutomationElement]
$S = [Windows.Automation.TreeScope]
$T = [Windows.Automation.ControlType]
function Find-Controls($root,$kind) {
    $root.FindAll($S::Descendants,[Windows.Automation.PropertyCondition]::new($A::ControlTypeProperty,$kind))
}
function Get-Identity($e) { $e.GetRuntimeId() -join '.' }
function Get-Selection {
    ($radios | ForEach-Object { $_.GetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern).Current.IsSelected }) -join ','
}
# One worker owns the page until Relay releases the card or closes stdin.
# Never navigate during a decision. Never follow a URL or simulate a keystroke.
function Get-Window {
    $windows = @(Get-Process -Name Antigravity | Where-Object { $_.MainWindowHandle -ne 0 })
    if ($windows.Count -ne 1) { throw 'window' }
    return $A::FromHandle($windows[0].MainWindowHandle)
}
function Get-Page {
    $pages = @(foreach ($doc in (Find-Controls $nav.win $T::Document)) {
        $p = $null
        if ($doc.TryGetCurrentPattern([Windows.Automation.ValuePattern]::Pattern,[ref]$p) -and
            $p.Current.Value -cmatch '^(http://127\.0\.0\.1:\d+)(/(?:c/[0-9a-f-]{36})?)(?:\?.*)?$') {
            @{ origin=$Matches[1]; route=$Matches[2]; url=$Matches[0]; doc=$doc }
        }
    })
    if ($pages.Count -eq 1) { return $pages[0] }
}
function Get-Back {
    Find-Controls $nav.win $T::Button | Where-Object { $_.Current.Name -cin @('Go Back','返回') }
}
function Invoke-Link($e) {
    if (!$e.Current.IsEnabled) { throw 'disabled' }
    $e.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
}
function Show-Page {
    $nav.window.SetWindowVisualState([Windows.Automation.WindowVisualState]::Normal)
    Start-Sleep -Milliseconds 900
}
function Hide-Page {
    $nav.window.SetWindowVisualState([Windows.Automation.WindowVisualState]::Minimized)
    Start-Sleep -Milliseconds 450
}
function Wait-Page {
    foreach ($i in 1..8) {
        $page = Get-Page
        if ($page) { return $page }
        Start-Sleep -Milliseconds 200
    }
}
function Open-Page {
    $nav.win = Get-Window
    $nav.window = $nav.win.GetCurrentPattern([Windows.Automation.WindowPattern]::Pattern)
    $nav.initial = $nav.window.Current.WindowVisualState
    $nav.min = $nav.initial -eq [Windows.Automation.WindowVisualState]::Minimized
    $nav.target = '/c/' + $req.id
    $null = Find-Controls $nav.win $T::Document
    Start-Sleep -Milliseconds 650
    $page = Get-Page
    # Chromium can defer a hidden navigation until the next restore.
    if ($nav.min -and (!$page -or $page.route -cne $nav.target)) {
        $nav.raised = $true
        Show-Page
        $page = Wait-Page
    }
    if (!$page) { throw 'route' }
    $nav.old = $page
    if ($page.route -ceq $nav.target) { return }
    if (@(Find-Controls $page.doc $T::RadioButton).Count -or @(Get-Back).Count -ne 1) { throw 'busy' }
    # Do not take over an active editor or switch away from a user at work.
    $focus = $A::FocusedElement
    if (!$nav.min -and $focus -and $focus.Current.ProcessId -eq $page.doc.Current.ProcessId) { throw 'active' }
    foreach ($i in 1..6) {
        $links = @(Find-Controls $page.doc $T::Hyperlink | Where-Object {
            $p = $null
            $_.TryGetCurrentPattern([Windows.Automation.ValuePattern]::Pattern,[ref]$p) -and
            $p.Current.Value -cmatch ('^' + [regex]::Escape($page.origin + $nav.target) + '(?:\?|$)')
        })
        if ($links.Count -or (Get-Page).url -cne $page.url) { break }
        Start-Sleep -Milliseconds 250
    }
    if ($links.Count -ne 1 -or (Get-Page).url -cne $page.url) { throw 'link' }
    $nav.switched = $true
    Invoke-Link $links[0]
    foreach ($i in 1..20) {
        Start-Sleep -Milliseconds 180
        $current = Get-Page
        if (!$current -or $current.url -ceq $page.url) { continue }
        if ($current.origin -cne $page.origin -or $current.route -cne $nav.target) { throw 'interrupted' }
        $nav.targetUrl = $current.url
        return
    }
    throw 'timeout'
}
function Restore-Page {
    if (!$nav.switched -and !$nav.raised) { return }
    if ($nav.held -and $nav.window.Current.WindowVisualState -ne $nav.initial) { return }
    $current = Get-Page
    if ($nav.switched -and (!$current -or $current.origin -cne $nav.old.origin -or
        $current.route -cne $nav.target -or ($nav.targetUrl -and $current.url -cne $nav.targetUrl))) {
        if ($nav.raised -and $current.url -ceq $nav.old.url) { Hide-Page }
        return
    }
    try {
        if ($nav.switched) {
            if ($nav.min -and !$nav.raised) { $nav.raised = $true; Show-Page }
            $back = @(Get-Back)
            if ($back.Count -ne 1 -or (Get-Page).url -cne $current.url) { throw 'back' }
            Invoke-Link $back[0]
            foreach ($i in 1..18) {
                Start-Sleep -Milliseconds 180
                if ((Get-Page).url -ceq $nav.old.url) { return }
            }
            throw 'restore'
        }
    } finally {
        if ($nav.raised) {
            $after = Get-Page
            if (!$nav.old -or $after.url -ceq $nav.old.url -or ($nav.switched -and $after.url -ceq $nav.targetUrl)) { Hide-Page }
        }
    }
}
function Get-Card {
    $win = Get-Window
    $docs = @(Find-Controls $win $T::Document | Where-Object {
        $p = $null
        !$_.Current.IsOffscreen -and $_.TryGetCurrentPattern([Windows.Automation.ValuePattern]::Pattern,[ref]$p) -and
        $p.Current.Value -cmatch ('^http://127\.0\.0\.1:\d+/c/' + [regex]::Escape($req.id) + '(?:\?|$)')
    })
    if ($docs.Count -ne 1) { throw 'document' }
    $doc = $docs[0]
    $r = @(Find-Controls $doc $T::RadioButton)
    $b = @(Find-Controls $doc $T::Button | Where-Object { $_.Current.Name -cmatch '^(Submit|提交)(?:\s+↵)?$' })
    if ($r.Count -ne 4 -or $b.Count -ne 1 -or
        $r[0].Current.Name -cnotin @('1 Yes, allow this time','1 是，仅本次允许') -or
        $r[1].Current.Name -cne ("2 Yes, and always allow '" + $req.command + "' in this conversation") -or
        $r[2].Current.Name -cne ("3 Yes, and always allow '" + $req.command + "'") -or
        $r[3].Current.Name -cnotmatch '^4 (No|否) ') { throw 'options' }
    # The reason field and No are siblings. Pin both to the same option
    # and verify the four option groups share the Submit button's parent.
    $walker = [Windows.Automation.TreeWalker]::RawViewWalker
    $panel = $walker.GetParent($b[0])
    $row = $walker.GetParent($r[3])
    foreach ($option in $r) {
        $group = $walker.GetParent($option)
        if ((Get-Identity ($walker.GetParent($group))) -cne (Get-Identity $panel)) { throw 'panel' }
    }
    $edit = @(Find-Controls $row $T::Edit)
    if ($edit.Count -ne 1) { throw 'edit' }
    $nodes = @($doc,$panel) + $r + $edit + $b
    foreach ($e in $nodes) { if ($e.Current.IsOffscreen) { throw 'hidden' } }
    $key = (@($win.Current.ProcessId) + @($nodes | ForEach-Object { Get-Identity $_ })) -join '/'
    return @{ key=$key; radios=$r; submit=$b[0]; value=$edit[0].GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern) }
}
function Wait-Card {
    $previous = $null
    foreach ($i in 1..14) {
        $page = Get-Page
        if ($page -and ($page.route -cne $nav.target -or $page.origin -cne $nav.old.origin)) { throw 'interrupted' }
        try {
            $candidate = Get-Card
            if ($candidate.key -ceq $previous) { return $candidate }
            $previous = $candidate.key
        } catch {
            $previous = $null
            if ($i -eq 14) { throw }
        }
        Start-Sleep -Milliseconds 300
    }
    throw 'unstable'
}
$nav = @{}
try {
    $req = [Console]::ReadLine() | ConvertFrom-Json
    if ($req.action -notin @('probe','allow','deny') -or !$req.id -or !$req.command) { throw 'input' }
    if ($req.action -eq 'probe' -and $req.navigate -eq $true) { Open-Page }
    # Chromium may defer its accessibility tree until the first query.
    if ($nav.win) { $card = Wait-Card }
    else { try { $card = Get-Card } catch { Start-Sleep -Milliseconds 800; $card = Get-Card } }
    $radios = $card.radios
    if ((Get-Selection) -ne 'True,False,False,False' -or $card.value.Current.Value -cne '' -or !$card.submit.Current.IsEnabled) { throw 'edited' }
    if ($req.action -eq 'probe') {
        if ($nav.raised) {
            Hide-Page
            $nav.raised = $false
            if ((Wait-Card).key -cne $card.key) { throw 'identity' }
        }
        $nav.held = $true
        [Console]::WriteLine($card.key)
        if ($req.navigate -eq $true) { $null = [Console]::ReadLine() }
        return
    }
    if ($req.key -cne $card.key) { throw 'changed' }
    [Console]::WriteLine('ready')
    if ([Console]::ReadLine() -cne 'prepare') { throw 'cancelled' }
    # Chromium can expose a cached tree but defer UI events while minimized.
    # Only restore the exact window whose original prompt was already matched.
    $nav.win = Get-Window
    $nav.window = $nav.win.GetCurrentPattern([Windows.Automation.WindowPattern]::Pattern)
    if ($nav.window.Current.WindowVisualState -eq [Windows.Automation.WindowVisualState]::Minimized) {
        $nav.old = Get-Page
        if (!$nav.old -or $nav.old.route -cne ('/c/' + $req.id)) { throw 'changed' }
        $nav.raised = $true
        Show-Page
        $card = Get-Card
        $radios = $card.radios
        if ($card.key -cne $req.key -or (Get-Selection) -ne 'True,False,False,False' -or
            $card.value.Current.Value -cne '' -or !$card.submit.Current.IsEnabled) { throw 'changed' }
    }
    $expected = 'True,False,False,False'
    if ($req.action -eq 'deny') {
        if (!$req.reason) { throw 'missing' }
        $expected = 'False,False,False,True'
        $radios[3].GetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern).Select()
        Start-Sleep -Milliseconds 350
        if ((Get-Selection) -ne $expected -or $card.value.Current.Value -cne '') { throw 'selection' }
        $card.value.SetValue($req.reason)
        Start-Sleep -Milliseconds 500
    }
    [Console]::WriteLine('prepared')
    if ([Console]::ReadLine() -cne 'commit') { throw 'cancelled' }
    $current = Get-Card
    if ($current.key -cne $card.key -or !$card.submit.Current.IsEnabled -or
        $card.value.Current.Value -cne $req.reason -or (Get-Selection) -ne $expected) { throw 'changed' }
    $card.submit.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
    if ($nav.raised) { Start-Sleep -Milliseconds 500 }
    [Console]::WriteLine('submitted')
} catch {
    # Export only fixed diagnostic labels, never exception text or window data.
    $label = $_.Exception.Message
    if ($label -cnotmatch '^(window|route|busy|active|link|disabled|interrupted|timeout|document|options|panel|edit|hidden|edited|identity|unstable|changed|cancelled|selection|missing|input)$') {
        $label = 'uia'
    }
    [Console]::Error.WriteLine('review-' + $label)
    exit 1
}
finally { Restore-Page }
