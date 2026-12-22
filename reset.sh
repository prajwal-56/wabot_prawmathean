#!/bin/bash

set -e

echo "Stopping..."
sudo systemctl stop wabot_rick2

echo "resetting... (removing auth info)"
rm -rf ./auth_info

sleep 5 

echo "get ready to scan the qr code"
timeout 30s node index.js  || true


echo "stopping this instance and starting the systemctl unit"
sudo systemctl start wabot_rick2

echo "bot restarted succesfully"
