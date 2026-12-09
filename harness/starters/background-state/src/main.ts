import { waitForEvenAppBridge } from '@evenrealities/even_hub_sdk'
import { start } from './app'

await start(await waitForEvenAppBridge())
