cd c:\Users\kevin\Downloads\FitVis\fitvis-extension
node -e "require('./extension.js'); console.log('module loads OK')"
vsce package --allow-missing-repository 2>&1 | Select-Object -Last 2
code --install-extension ".\fitvis-0.1.0.vsix" --force 2>&1 | Select-Object -First 1
