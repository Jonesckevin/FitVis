# FitVis – Garmin FIT Visualizer

Parse Garmin Activity `.FIT` files and visualize them right inside VS Code: route map, altitude/speed charts, heart-rate zones, laps and weekly aggregates.

You can also download the HTML file from the github repo if you want to load the folder with `.FIT` files instead.

## HTML File View
![example0.png](example0.png)

## Look at Activity via Folder via Table
![example0.png](example1.png)

## Single File View
![example0.png](example2.png)

## Commands

| Command | Description |
| --- | --- |
| `FitVis: Open FIT File` | Parse and visualize a single `.FIT` file |
| `FitVis: Scan Folder for .FIT Files` | Recursively scan a folder (e.g. `E:\GARMIN`) and list all activity files |
| `FitVis: Show All Data (Table)` | Show the raw decoded data table for a file |

Commands are also available from the Explorer context menu on `.fit` files and folders.

## Known Issues

- Altitude values may show Garmin's barometric offset quirk (−500 m) in some views; a display fix is on the roadmap.
- Corrupt or unreadable files are listed but skipped with a reason rather than failing the scan.

## License

[MIT](LICENSE)