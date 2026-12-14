# [IMU-connect](https://muk-labs.github.io/IMU-connect/)

Use your smartphone as a movement controller for a DAW or patch. Send motion from **ZIG SIM**, HyperIMU, another OSC app, or the phone's browser; see live streams and map them to MIDI CC. No Ableton Live or Max device is required.

```text
ZIG SIM / OSC app → local receiver → desktop browser → MIDI port → DAW
Phone browser → encrypted WebRTC connection → desktop browser → MIDI port → DAW
```

The **phone-browser route needs no phone app or local receiver**. Native UDP apps use a downloadable receiver; it includes the app and dependencies but still requires Node.js 20 or newer. A MIDI port is needed for either route: macOS includes the IAC bus, while some Windows or Linux setups need a virtual MIDI routing tool.

## Use ZIG SIM or another native sensor app

Native apps send UDP, which ordinary web pages cannot receive directly. The downloadable receiver handles that connection; setup does not require Git, npm commands, or a build.

1. Install [Node.js 20 or newer](https://nodejs.org/en/download) on the computer if it is not already installed.
2. [Download the IMU-connect receiver ZIP](https://muk-labs.github.io/IMU-connect/downloads/imu-connect-receiver.zip) and extract the whole archive. The download is published with the GitHub Pages build.
3. Double-click **Start receiver.command** on macOS or **Start receiver.cmd** on Windows. On Linux, open a terminal in the extracted folder and run `sh ./start-receiver.sh`. The launcher starts the receiver and opens its local browser interface with ZIG SIM selected. Keep the terminal window open while using it.
4. If the browser does not open, use the complete **local app** link printed in the terminal. Use a current desktop Chrome or Edge for Web MIDI. Click **Connect receiver** if needed.
5. Choose the computer's Wi-Fi or Ethernet address on the same network as the phone. The interface shows the destination UDP port, normally **2055**.

Keep the extracted files together: the launcher needs the bundled receiver and web interface. Stop the receiver with Ctrl+C in its terminal. The token printed in its links is private to that running session; restarting requires its new link. For another phone app, select its source in the interface.

### ZIG SIM

Install [ZIG SIM](https://apps.apple.com/us/app/zig-sim/id1112909974) on the phone, then:

1. Put the phone and computer on the same reachable Wi-Fi network. On iOS, allow ZIG SIM's **Local Network** access when asked; if previously denied, enable it in **Settings → Privacy & Security → Local Network**. [Apple's local-network permission guide](https://support.apple.com/102229)
2. In ZIG SIM's **Settings**, choose **OTHER APP** as Data Destination where that setting appears, **UDP** as Protocol, and **OSC** as Message Format.
3. Set **IP Address** to the computer address displayed by the connected receiver, and **Port Number** to its displayed UDP port. Do not enter `localhost` or `127.0.0.1`: those refer to the phone itself.
4. Choose **30 FPS** as an initial message rate. In the **Sensor** tab, enable **Gyro** first; add Acceleration, Quaternion, or Gravity after confirming reception.
5. Open ZIG SIM's **Start** tab to begin sending. Rotate the phone slowly and inspect Gyro X, Y, and Z in IMU-connect before mapping one to a CC.

The settings and supported motion commands follow the [official ZIG SIM setup guide](https://1-10.github.io/ZIGSIM_docs/tutorial.html). The chosen 30 FPS rate is a starting point, not a guaranteed delivery rate.

ZIG SIM gyro values use **radians/second**; acceleration and gravity use **g**; quaternion components are unitless X/Y/Z/W values. They are not interchangeable with browser sensor units or Euler angles. IMU-connect supplies readable labels for these known OSC messages and preserves their source addresses. Suggested mapping ranges are editable gesture ranges, not sensor hardware limits. See the [official motion-data documentation](https://github.com/1-10/ZIGSIM_docs/blob/master/src/features/motion.md).

### HyperIMU on Android

HyperIMU's UDP output is **CSV, not OSC**. Configure it as follows:

1. Start with **Accelerometer only** in the sensor list.
2. Set the streaming protocol to **UDP**.
3. Set **Server IP address** to the computer address displayed in IMU-connect, and **Server Port number** to its displayed UDP port, normally **2055**.
4. Set the sampling interval to **20 ms** for an initial target of 50 samples/second.
5. Disable **Timestamp, MAC address, Battery, GPS, and NMEA** packet extras, and leave **Prequel Packet** off. CR/LF and `#` packet endings are accepted.
6. Enable **Stay awake** if useful, return to the main screen, and start streaming with the HyperIMU wheel.

Inspect HyperIMU's Packet Preview to identify columns. Each selected sensor supplies three values in the app's sensor-list order. IMU-connect preserves column positions rather than guessing sensor identities. Changing sensors, their order, or packet extras changes what the columns mean: stop MIDI and recheck or recreate mappings afterward.

HyperIMU's **JSON** option uses TCP and is not supported by this UDP receiver. See the [official HyperIMU guide](https://ianovir.com/works/mobile/hyperimu/hyperimu-help/).

### Sensors2OSC or another OSC app

In [Sensors2OSC](https://sensors2.org/osc/), set the receiving host to the displayed computer address and the UDP port to the displayed port, normally **2055**. Enable the required sensor switches and the master sending switch. Other standard OSC applications use the same host and port with UDP transport. Numeric arguments appear as streams identified by OSC address and argument position. OSC bundles are decoded immediately; their timetags do not schedule playback.

For any native app, use the same reachable local network. Allow incoming UDP for the receiver through the computer's firewall. If routing is unreliable, temporarily turn off mobile data and disconnect VPNs. Guest-network isolation can block traffic even when both devices show the same Wi-Fi name.

## Use the browser connection

Once GitHub Pages deployment has succeeded, open [IMU-connect](https://muk-labs.github.io/IMU-connect/) on the **computer running your DAW**. Use a current desktop browser with Web MIDI support, such as Chrome or Edge.

1. Select **Phone browser**, open **Set up connection**, and click **Create pairing code**.
2. Scan its QR code with the phone, or open the complete pairing link in the phone's browser.
3. Wait for the phone to connect, then tap **Start sensors**. Allow motion/orientation access if asked; some browsers start without a permission prompt. Keep that page visible. It automatically requests that the screen stay awake while sending; **Screen kept awake while sending** confirms it is active. If the browser blocks it, the page shows guidance and a retry button. Stopping sensors releases it.
4. Move the phone and confirm that live values and plots appear on the desktop.
5. In **Explore signals**, select a stream and click **Map this signal**. Set its input range, MIDI channel, and CC number. Repeat for other streams.
6. Click **Enable MIDI**, choose the output port, and click **Start MIDI output**.

Both devices need internet access for initial pairing through the public signaling service. This deployment configures a project-owned Metered TURN relay as a fallback when WebRTC cannot find a direct route. Relayed sessions need continued internet access. Using the same Wi-Fi is a good starting point, but network isolation, NAT, browser permissions, or service availability can still prevent connection. The phone page must use **HTTPS**; opening an ordinary `http://192.168…` development URL will not provide the required secure sensor context.

Available motion and orientation readings depend on the phone, browser, permissions, and hardware. Missing readings are not treated as zero. Orientation angles are browser-provided measurements, not guaranteed compass headings. See [browser motion permissions](https://developer.mozilla.org/en-US/docs/Web/API/DeviceMotionEvent/requestPermission_static).

The pairing link contains a session credential. Share it only with the phone you want to use. One phone can connect to a session at a time. If you refresh the phone page, scan the QR code again; creating a new desktop session invalidates the previous link. PeerJS Cloud handles connection setup and Metered's STUN service helps discover connectivity. Those services see connection metadata. Sensor readings travel through an encrypted WebRTC data channel. Metered's TURN relay forwards encrypted traffic when needed without reading the sensor values. See [architecture and limitations](docs/architecture.md) for details.

### Configure a relay for this deployment

This is a one-time **project-owner** setup; phone and desktop users still need no installation or account. Both pages use the `iceServers` array in [`public/rtc-config.js`](public/rtc-config.js). The current deployment uses the owner's Metered Free Trial · Global plan: **500 MB per month**, shared across users of this app. The selected plan stops relay service at the monthly limit without overage charges and has no uptime SLA. Check the owner's dashboard for current usage and plan terms.

For Metered, create a TURN credential in its dashboard, then choose **Get credential → Show ICE Servers Array**. Replace the array in `rtc-config.js` with the exact supplied entries, preserving UDP, TCP, and TLS on port 443. Use credentials intended for browser clients; this static file is public. Never put the account-wide **Secret key** in the repository. Confirm the plan's actual allowance and limits in the dashboard. [Official setup guide](https://www.metered.ca/docs/turn-server-service/quickstart/)

Run `npm test` and `npm run build`, deploy both pages, and create a fresh pairing session. A configured server is not proof of a working relay: check for a `relay` candidate in connection diagnostics. A selected route containing `relay` confirms that the connection actually uses it. To verify fallback deliberately, test a local build with `iceTransportPolicy: 'relay'` in the `config` returned by `getPeerOptions()`, using matching desktop and phone builds; restore normal policy afterward. Confirm sensor delivery across the intended devices and networks before calling the issue resolved.

## Route MIDI into software

Web MIDI sends to **existing** MIDI ports; it cannot create a virtual MIDI bus. Configure a route to the destination application:

- **macOS:** In Audio MIDI Setup, open MIDI Studio, open **IAC Driver**, enable **Device is online**, and add a bus. Select that bus as the browser's output and your DAW's input. [Apple's IAC instructions](https://support.apple.com/guide/audio-midi-setup/transfer-midi-information-between-apps-ams1013/mac)
- **Windows:** Use an existing suitable MIDI port, or create a virtual port with a compatible routing tool such as [loopMIDI](https://www.tobias-erichsen.de/software/loopmidi.html). Keep the routing tool running and select the same port in both applications.
- **Linux:** Configure a virtual MIDI port or routing connection exposed by your system's MIDI setup. Availability depends on the browser and ALSA/JACK/PipeWire configuration.

Enable the port for control input in the DAW or patch, then use its MIDI-learn or mapping feature. Keep the desktop tab open. You can switch to your DAW, another app, or another browser tab while MIDI continues.

For each mapping:

- **MIDI channel:** 1–16, selecting a channel on the chosen output port.
- **CC number:** 0–119, identifying the controller. Numbers 120–127 are excluded because they are channel-mode commands.
- **CC value:** 0–127, produced from the mapped sensor value.

Move the sensor through your desired gesture, then click **Use observed range** to set its input bounds. Smoothing and inversion help shape the response. Give enabled mappings distinct channel/CC destinations; conflicting destinations prevent output from starting.

MIDI output starts **disabled**. Lost or stale input, a disconnected MIDI output, or a mapping edit disarms it. Switching away from the desktop tab keeps output running while fresh sensor data arrives. Resume and click Start MIDI output again when ready. Hiding the phone page pauses its sensors until you tap Start sensors again. The browser's **demo mode never sends MIDI**.

Mappings are saved in this browser when local storage is available. Use **Export preset** and **Import preset** to move them between browsers or sessions. Restored and imported mappings begin disabled so you can check their sources before enabling them.

## Troubleshooting

- **Phone controls do not load:** Use the displayed Reload page button, or open a fresh complete pairing link in Chrome on Android or Safari on iPhone. The phone's Connection details distinguish app loading from pairing-service, network, and session-confirmation failures.
- **QR pairing never connects:** Keep both pages open and check connection diagnostics on both devices. “Phone found” on the desktop means the pairing request arrived; a later timeout means the data connection did not open. Check that the desktop browser's Local Network permission is enabled where the OS provides it. If no direct route works, check whether connection diagnostics show a relay candidate and ask the project owner to check the relay's credential, service availability, and remaining monthly quota. Sensor permission comes after pairing and is a separate step.
- **Phone connects but no readings arrive:** Tap Start sensors after the connection is ready, allow motion access if asked, move the phone, and keep the page visible. A permission prompt is not shown in every browser. Try the phone's main browser instead of an embedded QR-reader browser. A connection alone does not prove sensor availability.
- **Motion permission denied:** Check the browser's site permissions and rescan the current QR code after reloading the phone page. Once connected, tap Start sensors again. Browsers that request permission need that explicit user action.
- **No MIDI output listed:** Create or enable a MIDI bus first, grant browser MIDI permission, and check browser support. Selecting an output does not enable sending by itself.
- **Background use:** The laptop tab can stay in the background. Keep the phone’s sensor page visible and both devices awake. Browser suspension or system sleep can still interrupt delivery; after an input gap of two seconds, start MIDI output again.
- **DAW receives nothing:** Enable MIDI sending, verify fresh mapped streams, and enable the same input port/channel in the DAW.
- **Receiver cannot connect:** Keep its launcher terminal open and use the fresh tokenized URL printed by that process. If Pages cannot reach it, allow local/loopback access in browser site permissions or use the printed local URL.
- **Receiver connects but no packets arrive:** Check phone destination IP, UDP port, same-network routing, firewall, VPN, and guest-network isolation. For ZIG SIM, also check Local Network permission, UDP/OSC settings, enabled sensors, and the Start tab. For undecodable packets, verify the sender's format.
- **Launcher reports Node.js missing:** Install Node.js 20 or newer, then reopen the launcher. The ZIP bundles application dependencies, not the Node runtime.
- **Launcher does not open:** Open Terminal in the extracted folder and run `node bridge/index.mjs --open --source zigsim`. On macOS, if the system blocks downloaded software, consult [Apple's guidance](https://support.apple.com/102445).

## Development and GitHub Pages

These commands are for contributors building from source; users of the receiver ZIP do not need them.

```sh
git clone https://github.com/MUK-Labs/IMU-connect.git
cd IMU-connect
npm ci
npm test       # automated checks
npm run build  # produce the static site in dist/
npm start      # local interface and optional UDP receiver
npm run simulate # synthetic CSV to the running receiver on UDP 2055
```

The build bundles PeerJS and the QR-code library with the static app and creates `dist/downloads/imu-connect-receiver.zip`, containing a bundled receiver, its web interface, and desktop launchers. Node.js is still required on the receiving computer. Run it before `npm start` and again after changing browser source files: the receiver serves `dist/`. A pairing code generated from the local desktop interface opens the published HTTPS phone page, so that path requires the Pages deployment to exist.

Run the simulator in a second terminal and stop it with Ctrl+C. Unlike the browser-only demo, it sends real UDP input and can drive MIDI if you explicitly enable output. It does not validate phone networking or physical MIDI routing. The source CLI accepts `npm start -- --source zigsim --open` to select the ZIG SIM guide and open the local page. Supported sources are `browser`, `hyperimu` (the CLI default), `zigsim`, and `osc`. For custom ports, use `npm start -- --udp-port 2055 --http-port 8080` with your chosen values; port `0` chooses an available port. Use the actual destination printed after startup; set `UDP_PORT` to the same UDP port when running the simulator.

For deployment, set **Repository Settings → Pages → Build and deployment → Source → GitHub Actions**. The workflow builds and deploys the static UI from `main`. The expected URL after a successful deployment is `https://muk-labs.github.io/IMU-connect/`; check the Actions result before treating it as live. GitHub Pages hosts the interface and phone sender, while PeerJS supplies external signaling.

## Verification scope

`npm test` covers mapping/scaling, MIDI message encoding, preset validation, phone-message validation, CSV/JSON/OSC parsing, receiver access controls, CLI argument/launch handling, and synthetic UDP-to-WebSocket delivery. Phone-message fixtures are mocked input; they do not exercise physical sensors or a cross-device WebRTC connection. The UDP integration test uses real local sockets and generated packets.

The test suite also exercises phone sender behavior in an isolated JavaScript VM with mocked browser and connection objects: permissions, missing readings, send rate, pause, disconnect, and stale-data handling. These code-level tests are separate from running on a physical phone.

Manual browser checks verified the desktop demo, editable CC mappings, the phone layout at 390 px, and real PeerJS/WebRTC pairing between two browser tabs. That verifies the pairing handshake without claiming a cross-device sensor or DAW test.

The browser demo and `npm run simulate` provide additional manual checks with simulated values. Those inputs do not establish physical phone permissions, network pairing reliability, MIDI driver compatibility, or DAW control. Physical ZIG SIM, other phone-app, and phone-browser-to-DAW operation remains unverified; test that full route with the intended hardware and software before relying on it in performance.
