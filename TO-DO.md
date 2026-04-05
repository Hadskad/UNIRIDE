Add a Persistent Disk (SQLite durability)
In the service → Disks → Add Disk

Mount Path: /var/data
Size: choose based on expected usage (start small if needed)
Then add an environment variable:

Key: UNIRIDE_DB_PATH
Value: /var/data/uniride.db
This makes SQLite persist across deploys/restarts (your code already reads UNIRIDE_DB_PATH in server/db.js).


To add a persistent disk in Render, navigate to your service in the Render Dashboard, go to the Disks tab, and click Add Disk. Specify a unique absolute mount path (e.g., /var/data) and choose a size (minimum 1 GB). This enables file persistence across deploys and restarts, as the default filesystem is ephemeral.


flutter run --release --dart-define=UNIRIDE_API_BASE_URL=https://uniride-backend-uoad.onrender.com

flutter build appbundle --release --dart-define=UNIRIDE_API_BASE_URL=https://uniride-backend-uoad.onrender.com

To update locations, update data/pickup_hubs.json