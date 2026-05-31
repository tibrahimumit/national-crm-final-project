# National CRM — Final Project

A web-based **Customer Relationship Management (CRM)** system developed as a graduation project. National CRM helps sales teams manage organizations, track leads, send emails via Gmail, run bulk campaigns, monitor performance, and get AI-assisted recommendations.

**Live demo:** Run locally (see [Getting Started](#getting-started))

---

## Features

| Module | Description |
|--------|-------------|
| **Organizations** | Manage customer organizations, view details, track activities and communication history |
| **Lead Management** | Create, filter, and track leads through the sales pipeline with status updates and logs |
| **Mail** | Send individual emails and manage Gmail threads directly from the CRM |
| **Bulk Mail** | Send bulk email campaigns to selected organizations |
| **Notifications** | In-app notification center for team updates |
| **Performance & KPI** | Sales performance metrics, logs, and AI-powered analytics |
| **User Management** | Admin-only panel to add and manage CRM users (admin / representative roles) |
| **AI Assistant** | OpenAI-powered suggestions for lead analysis, email drafts, and sales strategy |

---

## Tech Stack

- **Frontend:** HTML5, CSS3, Vanilla JavaScript (ES Modules)
- **Backend / Database:** Firebase Authentication & Cloud Firestore
- **Email:** Gmail API (OAuth 2.0)
- **AI:** OpenAI API (GPT)
- **UI Libraries:** Tom Select, Chart.js (where used)

---

## How It Works

### Authentication Flow

1. User opens the login page (`index.html`)
2. Signs in with **Google** or **Email/Password** via Firebase Auth
3. The system checks if the user exists in the Firestore `users` collection
4. Only registered users can access the dashboard; others are signed out
5. Admin users see additional menu items (e.g. User Management)

### Application Flow

```
Login → Dashboard (Organizations)
           ├── Organization Detail → Activities, Gmail connect, AI analysis
           ├── Mail → Gmail inbox, compose, AI reply
           ├── Bulk Mail → Campaign queue & send
           ├── Leads → Pipeline, logs, AI analysis
           ├── Notifications → Team alerts
           └── Performance → KPIs & reports
```

### Gmail Integration

Each CRM user connects their **own Gmail account** via OAuth 2.0:

1. User clicks "Connect Gmail" on an organization or mail page
2. Redirected to Google consent screen
3. After approval, tokens are stored locally (`localStorage`) per user
4. The CRM uses the Gmail API to read threads, send mail, and manage drafts

### Data Storage

All CRM data (organizations, leads, users, logs, notifications) is stored in **Cloud Firestore**. Gmail tokens are stored in the browser's `localStorage` per authenticated user.

---

## Project Structure

```
national-crm-final-project/
├── index.html              # Login page
├── gmail-callback.html     # Gmail OAuth callback handler
├── dashboard/              # Organizations dashboard
├── organizations/          # Organization detail & activities
├── leads/                  # Lead management
├── mail/                   # Email & bulk mail modules
├── notifications/          # Notification center
├── performance/            # KPI & performance reports
├── users/                  # Admin user management
├── js/
│   ├── firebase-config.js  # Firebase project configuration
│   ├── auth.js             # Authentication logic
│   ├── gmail-auth.js       # Gmail OAuth module
│   ├── ai-manager.js       # OpenAI integration
│   ├── local-secrets.example.js  # API key template (copy to local-secrets.js)
│   └── ...
├── css/                    # Stylesheets
├── data/                   # City/district JSON data
├── images/                 # Logos & assets
├── firestore.rules         # Firestore security rules
└── firestore.indexes.json  # Firestore indexes
```

---

## Getting Started

### Prerequisites

- [Node.js](https://nodejs.org/) (optional, for tooling)
- [VS Code](https://code.visualstudio.com/) with **Live Server** extension
- A [Firebase](https://firebase.google.com/) project
- [Google Cloud Console](https://console.cloud.google.com/) project with Gmail API enabled
- [OpenAI API](https://platform.openai.com/) key (for AI features)

### 1. Clone the Repository

```bash
git clone https://github.com/tibrahimumit/national-crm-final-project.git
cd national-crm-final-project
```

### 2. Configure API Keys

Copy the secrets template and fill in your keys:

```bash
cp js/local-secrets.example.js js/local-secrets.js
```

Edit `js/local-secrets.js`:

```javascript
export const GMAIL_CLIENT_SECRET = 'your-google-oauth-client-secret';
export const OPENAI_API_KEY = 'your-openai-api-key';
```

> `local-secrets.js` is gitignored and will **not** be pushed to GitHub.

### 3. Firebase Setup

1. Create a Firebase project at [console.firebase.google.com](https://console.firebase.google.com)
2. Enable **Authentication** (Google + Email/Password providers)
3. Create a **Firestore** database
4. Copy your Firebase config into `js/firebase-config.js`
5. Deploy Firestore rules: `firebase deploy --only firestore:rules`

### 4. Gmail OAuth Setup

1. In [Google Cloud Console](https://console.cloud.google.com/), enable the **Gmail API**
2. Create OAuth 2.0 credentials (Web application)
3. Add authorized redirect URI:
   ```
   http://127.0.0.1:5502/gmail-callback.html
   ```
4. Copy the **Client ID** into `js/gmail-auth.js` (`clientId` field)
5. Copy the **Client Secret** into `js/local-secrets.js`

### 5. Run Locally

> The app uses ES Modules and **must** be served over HTTP (not `file://`).

1. Open the project folder in VS Code
2. Right-click `index.html` → **Open with Live Server**
3. Make sure Live Server runs on **port 5502** (required for Gmail OAuth redirect)
   - VS Code settings → search `liveServer.settings.port` → set to `5502`
4. Open `http://127.0.0.1:5502` in your browser

### 6. First Login

1. Sign in with a registered account
2. An admin must first create user records in Firestore, or use the **Users** panel (admin only)
3. Connect Gmail from the Mail or Organization page to enable email features

---

## User Roles

| Role | Permissions |
|------|-------------|
| **Admin** | Full access including user management, all CRM modules |
| **Representative** | Access to organizations, leads, mail, notifications, and performance |

---

## Firestore Collections

| Collection | Purpose |
|------------|---------|
| `users` | CRM user profiles and roles |
| `organizations` | Customer organization records |
| `leads` | Lead pipeline data |
| `activities` | Organization activity logs |
| `notifications` | In-app notifications |
| `performance` | Sales KPI data |

---

## Screenshots

> Add screenshots of the login page, dashboard, lead management, and mail module here for your project report.

---

## Author

**İbrahim Ümit TAŞ**  
Graduation Project — National CRM

---

## License

This project was developed as a graduation assignment. All rights reserved.
