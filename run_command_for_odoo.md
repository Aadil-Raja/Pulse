# Start Odoo Community with Docker (Windows)

These instructions use the Odoo project already located at `C:\Users\zaidv\OneDrive\Desktop\ODOO`. Docker runs Odoo and its PostgreSQL database in separate containers, so you do not need to install Odoo or PostgreSQL directly on Windows.

## Start it the same way as before

1. **Open Docker Desktop.** Wait until Docker Desktop says it is running. Keep it open.
2. **Open PowerShell.** Open the Windows Start menu, type `PowerShell`, and select it.
3. **Go to the Odoo project folder.** Copy and paste this command, then press Enter:

   ```powershell
   cd "C:\Users\zaidv\OneDrive\Desktop\ODOO"
   ```

   This matters because the `docker-compose.yml` file is in this folder—not inside `addons`.

4. **Start Odoo and its database.** Run:

   ```powershell
   docker compose up -d
   ```

   In plain English: Docker reads the compose file, starts the PostgreSQL database and Odoo web application, and leaves them running in the background. The first run may take longer while Docker downloads the images. I used this exact command to start the containers.

5. **Wait a little for Odoo to finish starting**, then open this address in your web browser:

   [http://localhost:8069](http://localhost:8069)

6. **Sign in with your existing Odoo username and password.** This setup already has a database named `test_company` and the MuK add-ons are installed there. Use the Odoo account you previously created; the database master password in the config is not your normal Odoo sign-in password.

## Check whether it is running

In PowerShell, first make sure you are in the ODOO project folder as in step 3, then run:

```powershell
docker compose ps
```

The `odoo18-app` and `odoo18-db` services should show as running (usually `Up`). You can also see these services in Docker Desktop under **Containers**.

If the page does not load, check the Odoo startup messages with:

```powershell
docker compose logs --tail 50 odoo
```

## Stop and start it later

From the same ODOO project folder:

- Stop the containers but keep your data: `docker compose stop`
- Start the stopped containers again: `docker compose start`
- Start them if they are stopped or not created yet: `docker compose up -d`

Your database is kept in Docker's persistent volume when you stop the containers. **Do not run `docker compose down -v`** unless you intentionally want to delete that stored database data.

## Important distinction

- **Odoo sign-in password:** the username and password for your Odoo user account.
- **Database master password:** an administrator password used for database-management actions, configured in `config/odoo.conf`. It is currently set to `admin123`; change it before exposing this setup to other people or using it for anything beyond local testing.
