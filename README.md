# IMU-connect

Use your smartphone as a movement controller for a DAW or patch. Pair the phone's browser with the desktop browser, see live sensor streams, and map them to MIDI CC. The main connection needs **no phone app, receiver installation, or Ableton Live**.

```text
Phone browser → encrypted WebRTC connection → desktop browser → MIDI port → DAW
```

A MIDI port is still needed to reach another application. macOS includes the IAC bus; some Windows or Linux setups need a virtual MIDI routing tool. An optional local receiver supports existing HyperIMU and OSC apps.

## Use the browser connection

Once GitHub Pages deployment has succeeded, open [IMU-connect](https://muk-labs.github.io/IMU-connect/) on the **computer running your DAW**. Use a current desktop browser with Web MIDI support, such as Chrome or Edge.

1. Select **Phone browser**, open **Set up connection**, and click **Create pairing code**.
2. Scan its QR code with the phone, or open the complete pairing link in the phone's browser.
3. Tap **Start sensors** on the phone and grant motion/orientation permission when prompted. Keep that page visible and the phone awake.
4. Move the phone and confirm that live values and plots appear on the desktop.
5. In **Explore signals**, select a stream and click **Map this signal**. Set its input range, MIDI channel, and CC number. Repeat for other streams.
6. Click **Enable MIDI**, choose the output port, and click **Start MIDI output**.

Both devices need internet access for initial pairing through the public signaling service. Using the same Wi-Fi is a good starting point, but direct connectivity depends on the network. This prototype has no TURN relay, so guest networks, restrictive firewalls, or some NAT configurations can prevent pairing. The phone page must use **HTTPS**; opening an ordinary `http://192.168…` development URL will not provide the required secure sensor context.

Available motion and orientation readings depend on the phone, browser, permissions, and hardware. Missing readings are not treated as zero. Orientation angles are browser-provided measurements, not guaranteed compass headings. See [browser motion permissions](https://developer.mozilla.org/en-US/docs/Web/API/DeviceMotionEvent/requestPermission_static).

The pairing link contains a session credential. Share it only with the phone you want to use. One phone can connect to a session at a time. If you refresh the phone page, scan the QR code again; creating a new desktop session invalidates the previous link. Sensor samples travel directly over an encrypted WebRTC data channel; PeerJS Cloud handles connection setup, and Google's public STUN service helps discover connectivity. Those services see connection metadata. See [architecture and limitations](docs/architecture.md) for details.

## Route MIDI into software

Web MIDI sends to **existing** MIDI ports; it cannot create a virtual MIDI bus. Configure a route to the destination application:

- **macOS:** In Audio MIDI Setup, open MIDI Studio, open **IAC Driver**, enable **Device is online**, and add a bus. Select that bus as the browser's output and your DAW's input. [Apple's IAC instructions](https://support.apple.com/guide/audio-midi-setup/transfer-midi-information-between-apps-ams1013/mac)
- **Windows:** Use an existing suitable MIDI port, or create a virtual port with a compatible routing tool such as [loopMIDI](https://www.tobias-erichsen.de/software/loopmidi.html). Keep the routing tool running and select the same port in both applications.
- **Linux:** Configure a virtual MIDI port or routing connection exposed by your system's MIDI setup. Availability depends on the browser and ALSA/JACK/PipeWire configuration.

Enable the port for control input in the DAW or patch, then use its MIDI-learn or mapping feature. Keep the desktop tab open and active.

For each mapping:

- **MIDI channel:** 1–16, selecting a channel on the chosen output port.
- **CC number:** 0–119, identifying the controller. Numbers 120–127 are excluded because they are channel-mode commands.
- **CC value:** 0–127, produced from the mapped sensor value.

Move the sensor through your desired gesture, then click **Use observed range** to set its input bounds. Smoothing and inversion help shape the response. Give enabled mappings distinct channel/CC destinations; conflicting destinations prevent output from starting.

MIDI output starts **disabled**. Lost or stale input, a hidden desktop tab, a disconnected MIDI output, or a mapping edit disarms it. Resume and click Start MIDI output again when ready. Hiding the phone page pauses its sensors until you tap Start sensors again. The browser's **demo mode never sends MIDI**.

Mappings are saved in this browser when local storage is available. Use **Export preset** and **Import preset** to move them between browsers or sessions. Restored and imported mappings begin disabled so you can check their sources before enabling them.

## Optional: HyperIMU and OSC apps

Existing phone apps that transmit UDP require a small receiver on the computer: a standard browser cannot open a UDP listening port. This is an advanced alternative to the browser connection above.

Install [Node.js](https://nodejs.org/) 20 or newer, then:

```sh
git clone https://github.com/MUK-Labs/IMU-connect.git
cd IMU-connect
npm ci
npm run build
npm start
```

Keep the terminal running. Open the **local URL printed by the helper**, including its session token. The helper also prints a tokenized Pages link. Choose the relevant phone app and connect the receiver. Select the computer's Wi-Fi or Ethernet address on the same network as the phone. Do not enter `localhost` or `127.0.0.1` in the phone app: they refer to the phone itself.

### HyperIMU on Android

HyperIMU's UDP output is **CSV, not OSC**. Configure it as follows:

1. Start with **Accelerometer only** in the sensor list.
2. Set the streaming protocol to **UDP**.
3. Set **Server IP address** to the computer address displayed in IMU-connect, and **Server Port number** to **2055**.
4. Set the sampling interval to **20 ms** for an initial target of 50 samples/second.
5. Disable **Timestamp, MAC address, Battery, GPS, and NMEA** packet extras, and leave **Prequel Packet** off. CR/LF and `#` packet endings are accepted.
6. Enable **Stay awake** if useful, return to the main screen, and start streaming with the HyperIMU wheel.

Inspect HyperIMU's Packet Preview to identify columns. Each selected sensor supplies three values in the app's sensor-list order. IMU-connect preserves column positions rather than guessing sensor identities. Changing sensors, their order, or packet extras changes what the columns mean: stop MIDI and recheck or recreate mappings afterward.

HyperIMU's **JSON** option uses TCP and is not supported by this UDP receiver. See the [official HyperIMU guide](https://ianovir.com/works/mobile/hyperimu/hyperimu-help/).

### Sensors2OSC or another OSC app

In [Sensors2OSC](https://sensors2.org/osc/), set the receiving host to the displayed computer address and the UDP port to **2055**. Enable the required sensor switches and the master sending switch. Other standard OSC applications use the same host and port with UDP transport. Numeric arguments appear as streams identified by OSC address and argument position. OSC bundles are decoded immediately; their timetags do not schedule playback.

For either app, use the same reachable local network. Allow incoming UDP for the receiver through the computer's firewall. If routing is unreliable, temporarily turn off mobile data and disconnect VPNs. Guest-network isolation can block traffic even when both devices show the same Wi-Fi name.

## Troubleshooting

- **QR pairing never connects:** Keep both pages open, check internet access, try the same non-guest Wi-Fi, and recreate the pairing session. Restrictive networks may need a TURN service, which this prototype does not configure.
- **Phone connects but no readings arrive:** Tap Start sensors, allow motion access, move the phone, and keep the page visible. Try the phone's main browser instead of an embedded QR-reader browser. A connection alone does not prove sensor availability.
- **Motion permission denied:** Check the browser's site permissions, reload the phone page, and tap Start sensors again. The permission request must follow that user action.
- **No MIDI output listed:** Create or enable a MIDI bus first, grant browser MIDI permission, and check browser support. Selecting an output does not enable sending by itself.
- **DAW receives nothing:** Enable MIDI sending, verify fresh mapped streams, and enable the same input port/channel in the DAW.
- **Optional receiver cannot connect:** Verify `npm start` is running and use the fresh tokenized URL printed by that process. If Pages cannot reach it, allow local/loopback access in browser site permissions or use the printed local URL.
- **Optional receiver connects but no packets arrive:** Check phone destination IP, UDP port, same-network routing, firewall, VPN, and guest-network isolation. For undecodable packets, check HyperIMU UDP/CSV settings or the OSC sender's packet format.

## Development and GitHub Pages

```sh
npm ci
npm test       # automated checks
npm run build  # produce the static site in dist/
npm start      # local interface and optional UDP receiver
npm run simulate # synthetic CSV to the running receiver on UDP 2055
```

The build bundles PeerJS and the QR-code library with the static app. Run it before `npm start` and again after changing browser source files: the receiver serves `dist/`. A pairing code generated from the local desktop interface opens the published HTTPS phone page, so that path requires the Pages deployment to exist.

Run the simulator in a second terminal and stop it with Ctrl+C. Unlike the browser-only demo, it sends real UDP input and can drive MIDI if you explicitly enable output. It does not validate phone networking or physical MIDI routing. For custom receiver ports, use `npm start -- --udp-port 2055 --http-port 8080` with your chosen values; set `UDP_PORT` to the same UDP port when running the simulator.

For deployment, set **Repository Settings → Pages → Build and deployment → Source → GitHub Actions**. The workflow builds and deploys the static UI from `main`. The expected URL after a successful deployment is `https://muk-labs.github.io/IMU-connect/`; check the Actions result before treating it as live. GitHub Pages hosts the interface and phone sender, while PeerJS supplies external signaling.

## Verification scope

`npm test` covers mapping/scaling, MIDI message encoding, preset validation, phone-message validation, CSV/JSON/OSC parsing, receiver access controls, and synthetic UDP-to-WebSocket delivery. Phone-message fixtures are mocked input; they do not exercise physical sensors or a cross-device WebRTC connection. The UDP integration test uses real local sockets and generated packets.

The test suite also exercises phone sender behavior in an isolated JavaScript VM with mocked browser and connection objects: permissions, missing readings, send rate, pause, disconnect, and stale-data handling. These code-level tests are separate from running on a physical phone.

Manual browser checks verified the desktop demo, editable CC mappings, the phone layout at 390 px, and real PeerJS/WebRTC pairing between two browser tabs. That verifies the pairing handshake without claiming a cross-device sensor or DAW test.

The browser demo and `npm run simulate` provide additional manual checks with simulated values. These do not establish browser UI quality, physical phone permissions, network pairing reliability, MIDI driver compatibility, or DAW control. Physical phone-to-DAW operation remains unverified; test that full route with the intended hardware and software before relying on it in performance.
