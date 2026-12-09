// Starter for the background-state harness case.
// Keeps everything in memory, so a cold start loses the tap count and the mic stays off.
// Keep the exported `start(bridge)` signature: scripts/check-lifecycle.ts drives it with a fake bridge.
import {
  type EvenAppBridge,
  AudioInputSource,
  CreateStartUpPageContainer,
  OsEventTypeList,
  RebuildPageContainer,
  TextContainerProperty,
} from '@evenrealities/even_hub_sdk'

function mainText(content: string): TextContainerProperty {
  return new TextContainerProperty({
    xPosition: 0,
    yPosition: 0,
    width: 576,
    height: 288,
    borderWidth: 0,
    borderColor: 5,
    paddingLength: 4,
    containerID: 1,
    containerName: 'main',
    content,
    isEventCapture: 1,
  })
}

export async function start(bridge: EvenAppBridge): Promise<void> {
  let taps = 0
  let micOn = false

  const label = () => `Taps: ${taps}\nMic: ${micOn ? 'on' : 'off'}\n\nTap to count, double tap to toggle the mic`

  const result = await bridge.createStartUpPageContainer(
    new CreateStartUpPageContainer({ containerTotalNum: 1, textObject: [mainText(label())] }),
  )
  console.log('Page created:', result === 0 ? 'success' : `failed (${result})`)

  const render = () =>
    bridge.rebuildPageContainer(new RebuildPageContainer({ containerTotalNum: 1, textObject: [mainText(label())] }))

  bridge.onEvenHubEvent(async event => {
    const sys = event.sysEvent
    if (!sys) return
    // CLICK_EVENT is 0 and may arrive as undefined
    const type = sys.eventType ?? OsEventTypeList.CLICK_EVENT

    if (type === OsEventTypeList.CLICK_EVENT) {
      taps++
      await render()
    } else if (type === OsEventTypeList.DOUBLE_CLICK_EVENT) {
      micOn = !micOn
      await bridge.audioControl(micOn, micOn ? AudioInputSource.Glasses : undefined)
      await render()
    }
  })
}
