| Trail       | Distance (km) | Ascent (m) |
| ----------- | ------------: | ---------: |
| Lake shore  |             4 |         80 |
| Birch grove |             7 |        220 |
| Ridge loop  |            12 |        360 |

```html-embed table=previous
<style>
  body { padding: 12px 16px; font: 14px system-ui }
  select { margin-left: 8px; max-width: calc(100% - 56px); text-overflow: ellipsis }
</style>
<label>Show <select id="metric"></select></label>
<script>
  const select = document.querySelector('#metric')
  let column = 1
  function choose() {
    select.value = String(column)
    if (select.selectedIndex < 0) select.selectedIndex = select.length > 1 ? 1 : 0
  }
  folio.subscribe('metrics', value => {
    if (Number.isInteger(value)) column = value
    choose()
  })
  folio.watchTable(table => {
    select.replaceChildren()
    if (!table) return
    table.headers.forEach((name, i) => {
      select.add(new Option(name || 'Column ' + (i + 1), i))
    })
    choose()
  })
  select.onchange = () => folio.publish('metrics', Number(select.value))
</script>
```

```html-embed table=previous
<style>
  body { margin: 0; padding: 16px; font: 14px/1.5 system-ui }
  #chart { display: grid; gap: 12px; grid-template-columns: minmax(0, 28%) 1fr auto }
  span, strong { overflow-wrap: anywhere }
  .track { background: var(--folio-tint); border-radius: 4px }
  .bar { height: 100%; border-radius: inherit; background: var(--folio-accent) }
  strong { font-variant-numeric: tabular-nums; text-align: right }
</style>
<div id="title" style="font-weight:600;margin-bottom:12px"></div>
<div id="chart"></div>
<script>
  const chart = document.querySelector('#chart')
  let table, column = 1
  function draw() {
    chart.replaceChildren()
    const title = document.querySelector('#title')
    title.textContent = ''
    if (!table) {
      chart.textContent = 'Check the table reference.'
      return
    }
    const index = column >= 0 && column < table.headers.length ? column : table.headers.length > 1 ? 1 : 0
    const heading = table.headers[index] || 'Column ' + (index + 1)
    const cells = table.rows.map((row, i) => ({
      label: index ? row[0] : String(i + 1),
      text: row[index].trim()
    })).filter(cell => cell.text)
    if (!cells.length) {
      chart.textContent = 'The selected column is empty.'
      return
    }
    let data
    if (cells.every(cell => Number.isFinite(Number(cell.text)))) {
      title.textContent = heading
      data = cells.map(cell => ({ label: cell.label, value: Number(cell.text) }))
    } else {
      title.textContent = 'Count by ' + heading
      const counts = new Map()
      for (const {text} of cells) counts.set(text, (counts.get(text) || 0) + 1)
      data = Array.from(counts, ([label, value]) => ({label, value}))
    }
    const max = Math.max(...data.map(item => Math.abs(item.value))) || 1
    for (const {label, value} of data) {
      const name = document.createElement('span')
      name.textContent = label
      const track = document.createElement('div')
      track.className = 'track'
      const bar = document.createElement('div')
      bar.className = 'bar'
      bar.style.width = Math.abs(value) / max * 100 + '%'
      if (value < 0) bar.style.background = '#e68c52'
      track.append(bar)
      const number = document.createElement('strong')
      number.textContent = value
      chart.append(name, track, number)
    }
  }
  folio.watchTable(value => { table = value; draw() })
  folio.subscribe('metrics', value => {
    if (Number.isInteger(value)) column = value
    draw()
  })
</script>
```
