param(
  [Parameter(Mandatory = $true)]
  [string]$WorkbookPath
)

$ErrorActionPreference = "Stop"

Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
Add-Type -AssemblyName System.Xml

$MaxZipEntries = 5000
$MaxEntryBytes = 100MB
$MaxTotalUncompressedBytes = 500MB

$resolvedPath = (Resolve-Path -LiteralPath $WorkbookPath).Path
$fileInfo = Get-Item -LiteralPath $resolvedPath
$fileSize = [long]$fileInfo.Length

function New-SecureXmlReaderSettings {
  $settings = New-Object System.Xml.XmlReaderSettings
  $settings.DtdProcessing = [System.Xml.DtdProcessing]::Prohibit
  $settings.XmlResolver = $null
  $settings.IgnoreWhitespace = $true
  $settings.IgnoreComments = $true
  return $settings
}

function Read-EntryXmlDocument {
  param(
    [System.IO.Compression.ZipArchive]$Archive,
    [string]$EntryName
  )
  $entry = $Archive.Entries | Where-Object { $_.FullName.Replace('\', '/') -eq $EntryName } | Select-Object -First 1
  if ($null -eq $entry) {
    throw "Required ZIP entry not found: $EntryName"
  }
  if ($entry.Length -gt $MaxEntryBytes) {
    throw "ZIP entry '$EntryName' exceeds 100 MB uncompressed limit ($($entry.Length) bytes)."
  }

  $stream = $null
  $reader = $null
  try {
    $stream = $entry.Open()
    $settings = New-SecureXmlReaderSettings
    $reader = [System.Xml.XmlReader]::Create($stream, $settings)
    $doc = New-Object System.Xml.XmlDocument
    $doc.XmlResolver = $null
    $doc.Load($reader)
    return $doc
  } catch {
    throw "Failed parsing XML entry '$EntryName': $($_.Exception.Message)"
  } finally {
    if ($null -ne $reader) { $reader.Dispose() }
    if ($null -ne $stream) { $stream.Dispose() }
  }
}

function Resolve-PackageRelationshipTarget {
  param(
    [string]$BaseDir,
    [string]$Target,
    [string]$TargetMode,
    [string]$RelId
  )

  if ($TargetMode -eq "External") {
    throw "External relationship '$RelId' ('$Target') is not permitted inside workbook relationships."
  }
  if ([string]::IsNullOrWhiteSpace($Target)) {
    throw "Empty relationship target for '$RelId'."
  }
  $norm = $Target.Replace('\', '/').Trim()
  if ($norm -match '^[a-zA-Z][a-zA-Z0-9+.-]*:' -or $norm.StartsWith("//")) {
    throw "External or URI relationship target '$Target' is not permitted for '$RelId'."
  }

  $combined = if ($norm.StartsWith("/")) {
    $norm.TrimStart("/")
  } elseif ([string]::IsNullOrEmpty($BaseDir)) {
    $norm
  } else {
    "$BaseDir/$norm"
  }

  $stack = New-Object System.Collections.Generic.List[string]
  foreach ($seg in $combined.Split('/')) {
    if ($seg -eq "" -or $seg -eq ".") { continue }
    if ($seg -eq "..") {
      if ($stack.Count -eq 0) {
        throw "Relationship target '$Target' ('$RelId') escapes the ZIP package root."
      }
      $stack.RemoveAt($stack.Count - 1)
    } else {
      $stack.Add($seg)
    }
  }

  if ($stack.Count -eq 0) {
    throw "Relationship target '$Target' ('$RelId') resolved to empty package path."
  }
  return ($stack -join "/")
}

$archive = $null
try {
  $archive = [System.IO.Compression.ZipFile]::OpenRead($resolvedPath)

  $entryCount = $archive.Entries.Count
  if ($entryCount -gt $MaxZipEntries) {
    throw "ZIP entry count ($entryCount) exceeds maximum limit ($MaxZipEntries)."
  }

  [long]$totalCompressed = 0
  [long]$totalUncompressed = 0
  foreach ($entry in $archive.Entries) {
    if ($entry.Length -gt $MaxEntryBytes) {
      throw "ZIP entry '$($entry.FullName)' exceeds 100 MB limit ($($entry.Length) bytes)."
    }
    $totalCompressed += $entry.CompressedLength
    $totalUncompressed += $entry.Length
    if ($totalUncompressed -gt $MaxTotalUncompressedBytes) {
      throw "Total uncompressed size exceeds 500 MB limit ($totalUncompressed bytes)."
    }
  }

  $compressionRatio = if ($totalCompressed -gt 0) {
    [Math]::Round($totalUncompressed / [double]$totalCompressed, 2)
  } else {
    0
  }

  # 1. Shared Strings count (optional part)
  $sharedStringsCount = 0
  $sstEntry = $archive.Entries | Where-Object { $_.FullName.Replace('\', '/') -eq "xl/sharedStrings.xml" } | Select-Object -First 1
  if ($null -ne $sstEntry) {
    $sstStream = $null
    $sstReader = $null
    try {
      $sstStream = $sstEntry.Open()
      $sstReader = [System.Xml.XmlReader]::Create($sstStream, (New-SecureXmlReaderSettings))
      while ($sstReader.Read()) {
        if ($sstReader.NodeType -eq [System.Xml.XmlNodeType]::Element -and $sstReader.LocalName -eq "si") {
          $sharedStringsCount++
        }
      }
    } catch {
      throw "Failed reading xl/sharedStrings.xml: $($_.Exception.Message)"
    } finally {
      if ($null -ne $sstReader) { $sstReader.Dispose() }
      if ($null -ne $sstStream) { $sstStream.Dispose() }
    }
  }

  # 2. Parse xl/workbook.xml and xl/_rels/workbook.xml.rels
  $wbDoc = Read-EntryXmlDocument -Archive $archive -EntryName "xl/workbook.xml"
  $relsDoc = Read-EntryXmlDocument -Archive $archive -EntryName "xl/_rels/workbook.xml.rels"

  $relMap = @{}
  foreach ($relNode in $relsDoc.SelectNodes("//*[local-name()='Relationship']")) {
    $rid = $relNode.GetAttribute("Id")
    $target = $relNode.GetAttribute("Target")
    $targetMode = $relNode.GetAttribute("TargetMode")
    if ($rid) {
      $relMap[$rid] = [PSCustomObject]@{
        Target     = $target
        TargetMode = $targetMode
      }
    }
  }

  $sheetNodes = $wbDoc.SelectNodes("//*[local-name()='sheets']/*[local-name()='sheet']")
  $sheets = @()
  $hiddenSheetCount = 0
  $veryHiddenSheetCount = 0

  $knownErrors = @("#REF!", "#N/A", "#DIV/0!", "#VALUE!", "#NAME?", "#NUM!", "#NULL!")
  $totalFormulas = 0
  $totalFormulasWithCachedValue = 0
  $totalFormulasWithEmptyCachedElement = 0
  $totalFormulasWithoutCachedElement = 0
  $totalFormulaErrorCells = 0
  $totalNonFormulaErrorCells = 0
  $totalUnknownErrorCells = 0
  $totalMergedCells = 0
  $totalHiddenRows = 0
  $totalHiddenCols = 0
  $totalHiddenColRanges = 0

  $globalErrorBreakdown = [ordered]@{}
  foreach ($errCode in $knownErrors) { $globalErrorBreakdown[$errCode] = 0 }

  $sheetIdx = 0
  foreach ($sNode in $sheetNodes) {
    $sheetIdx++
    $sheetName = $sNode.GetAttribute("name")
    $state = $sNode.GetAttribute("state")
    if ([string]::IsNullOrWhiteSpace($state)) { $state = "visible" }
    if ($state -eq "hidden") { $hiddenSheetCount++ }
    elseif ($state -eq "veryHidden") { $veryHiddenSheetCount++ }

    $rId = $sNode.GetAttribute("id", "http://schemas.openxmlformats.org/officeDocument/2006/relationships")
    if ([string]::IsNullOrWhiteSpace($rId)) {
      $rId = $sNode.GetAttribute("r:id")
    }
    if (-not $relMap.ContainsKey($rId)) {
      throw "Worksheet '$sheetName' relationship '$rId' not found in xl/_rels/workbook.xml.rels."
    }

    $relObj = $relMap[$rId]
    $targetPath = Resolve-PackageRelationshipTarget -BaseDir "xl" -Target $relObj.Target -TargetMode $relObj.TargetMode -RelId $rId

    Write-Host "[$sheetIdx/$($sheetNodes.Count)] Inspecting worksheet '$sheetName' ($state) -> $targetPath"

    $wsEntry = $archive.Entries | Where-Object { $_.FullName.Replace('\', '/') -eq $targetPath } | Select-Object -First 1
    if ($null -eq $wsEntry) {
      throw "Worksheet '$sheetName' target ZIP entry '$targetPath' is missing."
    }

    $wsFormulas = 0
    $wsFormulasWithCachedValue = 0
    $wsFormulasWithEmptyCachedElement = 0
    $wsFormulasWithoutCachedElement = 0
    $wsFormulaErrorCells = 0
    $wsNonFormulaErrorCells = 0
    $wsUnknownErrorCells = 0
    $wsErrorSamples = @()
    $wsMergedRanges = @()
    $wsHiddenRows = 0
    $wsHiddenColsCount = 0
    $wsHiddenColRanges = @()

    $wsStream = $null
    $wsReader = $null
    try {
      $wsStream = $wsEntry.Open()
      $wsReader = [System.Xml.XmlReader]::Create($wsStream, (New-SecureXmlReaderSettings))

      $inCell = $false
      $cellRef = ""
      $cellType = ""
      $hasFormula = $false
      $hasVElement = $false
      $cellValText = ""
      $inValue = $false

      while ($wsReader.Read()) {
        if ($wsReader.NodeType -eq [System.Xml.XmlNodeType]::Element) {
          switch ($wsReader.LocalName) {
            "col" {
              $hiddenAttr = $wsReader.GetAttribute("hidden")
              if ($hiddenAttr -eq "1" -or $hiddenAttr -eq "true") {
                $minAttr = $wsReader.GetAttribute("min")
                $maxAttr = $wsReader.GetAttribute("max")
                $minCol = if ($minAttr) { [int]$minAttr } else { 1 }
                $maxCol = if ($maxAttr) { [int]$maxAttr } else { $minCol }
                if ($minCol -lt 1 -or $maxCol -lt $minCol) {
                  throw "Invalid hidden <col> range min='$minAttr' max='$maxAttr' in '$sheetName'."
                }
                $spanCount = $maxCol - $minCol + 1
                $wsHiddenColsCount += $spanCount
                $wsHiddenColRanges += "${minCol}:${maxCol} (${spanCount})"
              }
            }
            "row" {
              $hiddenAttr = $wsReader.GetAttribute("hidden")
              if ($hiddenAttr -eq "1" -or $hiddenAttr -eq "true") {
                $wsHiddenRows++
              }
            }
            "mergeCell" {
              $mRef = $wsReader.GetAttribute("ref")
              if ($mRef) { $wsMergedRanges += $mRef }
            }
            "c" {
              $inCell = $true
              $cellRef = $wsReader.GetAttribute("r")
              $cellType = $wsReader.GetAttribute("t")
              $hasFormula = $false
              $hasVElement = $false
              $cellValText = ""
              $inValue = $false
              if ($wsReader.IsEmptyElement) {
                $inCell = $false
              }
            }
            "f" {
              if ($inCell) {
                $hasFormula = $true
              }
            }
            "v" {
              if ($inCell) {
                $hasVElement = $true
                if (-not $wsReader.IsEmptyElement) {
                  $inValue = $true
                }
              }
            }
          }
        } elseif ($wsReader.NodeType -eq [System.Xml.XmlNodeType]::Text -or $wsReader.NodeType -eq [System.Xml.XmlNodeType]::SignificantWhitespace) {
          if ($inValue) {
            $cellValText += $wsReader.Value
          }
        } elseif ($wsReader.NodeType -eq [System.Xml.XmlNodeType]::EndElement) {
          switch ($wsReader.LocalName) {
            "v" { $inValue = $false }
            "c" {
              if ($inCell) {
                if ($hasFormula) {
                  $wsFormulas++
                  if (-not $hasVElement) {
                    $wsFormulasWithoutCachedElement++
                  } elseif ($cellValText.Length -eq 0) {
                    $wsFormulasWithEmptyCachedElement++
                  } else {
                    $wsFormulasWithCachedValue++
                  }
                }

                $trimmedVal = $cellValText.Trim()
                $isKnownErrorVal = $knownErrors -contains $trimmedVal
                if ($isKnownErrorVal) {
                  if ($hasFormula) {
                    $wsFormulaErrorCells++
                  } else {
                    $wsNonFormulaErrorCells++
                  }
                  $globalErrorBreakdown[$trimmedVal]++
                  if ($wsErrorSamples.Count -lt 25) {
                    $kindTag = if ($hasFormula) { "formula" } else { "non-formula" }
                    $wsErrorSamples += "${cellRef}:${trimmedVal} (${kindTag})"
                  }
                } elseif ($cellType -eq "e") {
                  $wsUnknownErrorCells++
                  if ($hasFormula) {
                    $wsFormulaErrorCells++
                  } else {
                    $wsNonFormulaErrorCells++
                  }
                  if ($wsErrorSamples.Count -lt 25) {
                    $kindTag = if ($hasFormula) { "formula" } else { "non-formula" }
                    $wsErrorSamples += "${cellRef}:UNKNOWN_ERROR('${trimmedVal}', ${kindTag})"
                  }
                }
              }
              $inCell = $false
            }
          }
        }
      }
    } catch {
      throw "Error inspecting worksheet '$sheetName' ($targetPath): $($_.Exception.Message)"
    } finally {
      if ($null -ne $wsReader) { $wsReader.Dispose() }
      if ($null -ne $wsStream) { $wsStream.Dispose() }
    }

    if ($wsFormulas -ne ($wsFormulasWithCachedValue + $wsFormulasWithEmptyCachedElement + $wsFormulasWithoutCachedElement)) {
      throw "Sanity check failed on worksheet '$sheetName': formula category sum mismatch."
    }

    $totalFormulas += $wsFormulas
    $totalFormulasWithCachedValue += $wsFormulasWithCachedValue
    $totalFormulasWithEmptyCachedElement += $wsFormulasWithEmptyCachedElement
    $totalFormulasWithoutCachedElement += $wsFormulasWithoutCachedElement
    $totalFormulaErrorCells += $wsFormulaErrorCells
    $totalNonFormulaErrorCells += $wsNonFormulaErrorCells
    $totalUnknownErrorCells += $wsUnknownErrorCells
    $totalMergedCells += $wsMergedRanges.Count
    $totalHiddenRows += $wsHiddenRows
    $totalHiddenCols += $wsHiddenColsCount
    $totalHiddenColRanges += $wsHiddenColRanges.Count

    $sheets += [PSCustomObject]@{
      index = $sheetIdx
      name = $sheetName
      state = $state
      target = $targetPath
      formulas = $wsFormulas
      formulasWithCachedValue = $wsFormulasWithCachedValue
      formulasWithEmptyCachedElement = $wsFormulasWithEmptyCachedElement
      formulasWithoutCachedElement = $wsFormulasWithoutCachedElement
      formulaErrorCells = $wsFormulaErrorCells
      nonFormulaErrorCells = $wsNonFormulaErrorCells
      unknownErrorCells = $wsUnknownErrorCells
      errorSamples = $wsErrorSamples
      mergedCount = $wsMergedRanges.Count
      mergedSamples = @($wsMergedRanges | Select-Object -First 10)
      hiddenRows = $wsHiddenRows
      hiddenCols = $wsHiddenColsCount
      hiddenColRanges = @($wsHiddenColRanges)
    }
  }

  # Workbook-level sanity checks
  $sumWsFormulas = ($sheets | Measure-Object -Property formulas -Sum).Sum
  $sumWsCached = ($sheets | Measure-Object -Property formulasWithCachedValue -Sum).Sum
  $sumWsEmptyV = ($sheets | Measure-Object -Property formulasWithEmptyCachedElement -Sum).Sum
  $sumWsNoV = ($sheets | Measure-Object -Property formulasWithoutCachedElement -Sum).Sum
  $sumWsFormulaErr = ($sheets | Measure-Object -Property formulaErrorCells -Sum).Sum
  $sumWsNonFormulaErr = ($sheets | Measure-Object -Property nonFormulaErrorCells -Sum).Sum
  $sumWsUnknownErr = ($sheets | Measure-Object -Property unknownErrorCells -Sum).Sum
  $sumWsMerged = ($sheets | Measure-Object -Property mergedCount -Sum).Sum
  $sumWsHiddenRows = ($sheets | Measure-Object -Property hiddenRows -Sum).Sum
  $sumWsHiddenCols = ($sheets | Measure-Object -Property hiddenCols -Sum).Sum

  $knownErrorSum = 0
  foreach ($k in $globalErrorBreakdown.Keys) {
    $knownErrorSum += $globalErrorBreakdown[$k]
  }
  $allErrorCells = $totalFormulaErrorCells + $totalNonFormulaErrorCells

  if ($totalFormulas -ne ($totalFormulasWithCachedValue + $totalFormulasWithEmptyCachedElement + $totalFormulasWithoutCachedElement)) {
    throw "Sanity check failed: totalFormulas ($totalFormulas) != cachedValue ($totalFormulasWithCachedValue) + emptyV ($totalFormulasWithEmptyCachedElement) + missingV ($totalFormulasWithoutCachedElement)."
  }
  if ($totalFormulas -ne $sumWsFormulas -or
      $totalFormulasWithCachedValue -ne $sumWsCached -or
      $totalFormulasWithEmptyCachedElement -ne $sumWsEmptyV -or
      $totalFormulasWithoutCachedElement -ne $sumWsNoV -or
      $totalFormulaErrorCells -ne $sumWsFormulaErr -or
      $totalNonFormulaErrorCells -ne $sumWsNonFormulaErr -or
      $totalUnknownErrorCells -ne $sumWsUnknownErr -or
      $totalMergedCells -ne $sumWsMerged -or
      $totalHiddenRows -ne $sumWsHiddenRows -or
      $totalHiddenCols -ne $sumWsHiddenCols) {
    throw "Sanity check failed: worksheet sum mismatch against workbook totals."
  }
  if (($knownErrorSum + $totalUnknownErrorCells) -ne $allErrorCells) {
    throw "Sanity check failed: errorBreakdown ($knownErrorSum) + unknownErrors ($totalUnknownErrorCells) != allErrorCells ($allErrorCells)."
  }

  $summary = [PSCustomObject]@{
    workbookPath = $WorkbookPath
    fileSizeBytes = $fileSize
    zipEntryCount = $entryCount
    totalCompressedBytes = $totalCompressed
    totalUncompressedBytes = $totalUncompressed
    compressionRatio = $compressionRatio
    sharedStringsCount = $sharedStringsCount
    worksheetCount = $sheets.Count
    hiddenSheets = $hiddenSheetCount
    veryHiddenSheets = $veryHiddenSheetCount
    totalFormulas = $totalFormulas
    totalFormulasWithCachedValue = $totalFormulasWithCachedValue
    totalFormulasWithEmptyCachedElement = $totalFormulasWithEmptyCachedElement
    totalFormulasWithoutCachedElement = $totalFormulasWithoutCachedElement
    totalAllErrorCells = $allErrorCells
    totalFormulaErrorCells = $totalFormulaErrorCells
    totalNonFormulaErrorCells = $totalNonFormulaErrorCells
    totalKnownErrorCells = $knownErrorSum
    totalUnknownErrorCells = $totalUnknownErrorCells
    errorBreakdown = $globalErrorBreakdown
    totalMergedCells = $totalMergedCells
    totalHiddenRows = $totalHiddenRows
    totalHiddenCols = $totalHiddenCols
    totalHiddenColRanges = $totalHiddenColRanges
    sanityChecksPassed = $true
    worksheets = $sheets
  }

  Write-Output ($summary | ConvertTo-Json -Depth 6)
} finally {
  if ($null -ne $archive) { $archive.Dispose() }
}
