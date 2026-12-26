import { BarChart, LineChart, PieChart } from 'echarts/charts'
import { GridComponent, TooltipComponent } from 'echarts/components'
import { init, use as add } from 'echarts/core'
import { UniversalTransition } from 'echarts/features'
import { SVGRenderer } from 'echarts/renderers'

// The parts of ECharts that Folio uses. They load with the first chart. An SVG takes the
// colors of the theme as they are, and stays sharp in every size.
add([BarChart, LineChart, PieChart, GridComponent, TooltipComponent, UniversalTransition, SVGRenderer])

export const newChart = (element: HTMLElement) =>
  init(element, null, {
    renderer: 'svg',
    // It has no size where nothing is laid out, such as in a test.
    width: element.clientWidth || 640,
    height: element.clientHeight || 300,
  })
