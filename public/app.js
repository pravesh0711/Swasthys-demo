const state = {
  user: null,
  profile: null,
  samples: [],
  activeTab: null,
};

const RECORD_TYPES = ['DISCHARGE_SUMMARY', 'LAB_REPORT', 'PRESCRIPTION', 'IMAGING', 'OTHER'];

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function fmtBytes(bytes) {
  const b = Number(bytes || 0);
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  if (b < 1024 * 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(2)} MB`;
  return `${(b / (1024 * 1024 * 1024)).toFixed(3)} GB`;
}

function showToast(msg, isError = false) {
  const el = document.getElementById('toast-banner');
  el.textContent = msg;
  el.className = `toast ${isError ? 'error' : ''}`;
  el.classList.remove('hidden');
  setTimeout(() => el.classList.add('hidden'), 6000);
}

async function api(url, options = {}) {
  const opts = {
    credentials: 'same-origin',
    ...options,
    headers: {
      ...(options.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
      ...(options.headers || {}),
    },
  };
  const res = await fetch(url, opts);
  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('application/json') ? await res.json() : await res.text();
  if (!res.ok) {
    throw new Error((data && data.error) || `Request failed (${res.status})`);
  }
  return data;
}

function navigate(path) {
  if (window.location.pathname !== path) {
    window.history.pushState({}, '', path);
    state.activeTab = null;
  }
  renderRoute();
}

function dashboardPathForRole(role) {
  if (role === 'PATIENT') return '/patient';
  if (role === 'HOSPITAL') return '/hospital';
  if (role === 'INSURER') return '/insurer';
  if (role === 'ADMIN') return '/admin';
  return '/';
}

function renderNav() {
  const nav = document.getElementById('main-nav');
  const path = window.location.pathname;
  const links = [{ href: '/', label: 'Home' }];

  if (!state.user) {
    links.push({ href: '/login', label: 'Sign In' });
    links.push({ href: '/register', label: 'Register' });
    links.push({ href: '/claim', label: 'Claim Profile' });
  } else {
    const dash = dashboardPathForRole(state.user.role);
    links.push({ href: dash, label: `${state.user.role} Workspace` });
    links.push({ href: '/claim', label: 'Claim Profile' });
  }

  nav.innerHTML =
    links
      .map(
        (l) =>
          `<a href="${l.href}" data-nav="${l.href}" class="${path === l.href ? 'active' : ''}">${esc(l.label)}</a>`
      )
      .join('') +
    (state.user
      ? `<button type="button" id="logout-btn">Sign Out (${esc(state.user.fullName)})</button>`
      : '');

  nav.querySelectorAll('[data-nav]').forEach((a) => {
    a.addEventListener('click', (e) => {
      e.preventDefault();
      nav.classList.remove('open');
      navigate(a.getAttribute('data-nav'));
    });
  });

  const logoutBtn = document.getElementById('logout-btn');
  if (logoutBtn) {
    logoutBtn.addEventListener('click', async () => {
      await api('/api/auth/logout', { method: 'POST' });
      state.user = null;
      state.profile = null;
      state.activeTab = null;
      showToast('Signed out.');
      navigate('/');
    });
  }
}

async function renderLanding(root) {
  root.innerHTML = `
    <div class="card hero">
      <span class="badge">Patient-Owned Records &middot; Zero-Trust Consent</span>
      <h1>SWASTHYA</h1>
      <p><strong>Powered by OriginStack.ai</strong> &mdash; Medical records belong to the patient, never the hospital. Hospitals upload discharge reports to your <code>SW-XXXX</code> Health ID; nothing outside a hospital's own uploads is visible without explicit, time-bound, revocable patient permission.</p>
      <div class="btn-row">
        ${
          state.user
            ? `<button class="btn btn-secondary" id="go-dash-btn">Open ${esc(state.user.role)} Workspace</button>`
            : `<button class="btn btn-secondary" id="go-login-btn">Sign In / Sample Accounts</button>
               <button class="btn" id="go-reg-btn">Create Health ID</button>
               <button class="btn btn-secondary" id="go-claim-btn">Claim Hospital Profile (/claim)</button>`
        }
      </div>
    </div>

    <div class="grid-3">
      <div class="card">
        <h3>1. Patient Sovereignty</h3>
        <p class="muted"><code>SW-XXXX</code> Health ID, signed QR &amp; downloadable PDF card, source-labelled records timeline, 1 GB storage with lossless idle compression, self-service export &amp; delete.</p>
      </div>
      <div class="card">
        <h3>2. Strict Consent &amp; Audit</h3>
        <p class="muted">Approve, narrow by record type &amp; duration, decline, or revoke immediately. Every access is recorded in a hash-chained history the patient can inspect.</p>
      </div>
      <div class="card">
        <h3>3. Hospital, Insurer &amp; Admin</h3>
        <p class="muted">Hospitals see only own uploads &amp; create Pending desk profiles (hashed last-4 Aadhaar/PAN). Insurers see only approved documents. Super Admin verifies &amp; monitors.</p>
      </div>
    </div>

    <div class="card">
      <h2>Honest Integration Roadmap</h2>
      <p class="muted">Only live, working features are presented as active. The integrations below are explicitly <strong>Planned</strong>:</p>
      <div class="grid-3">
        <div class="stat-tile">
          <span class="badge badge-planned">Planned</span>
          <h4>FHIR R4 Bundle Export</h4>
          <p class="muted">Standardized FHIR R4 clinical resource mapping is planned for a future release.</p>
        </div>
        <div class="stat-tile">
          <span class="badge badge-planned">Planned</span>
          <h4>ABDM / ABHA Bridge</h4>
          <p class="muted">National Health Authority ABHA linkage is planned and not connected in this build.</p>
        </div>
        <div class="stat-tile">
          <span class="badge badge-planned">Planned</span>
          <h4>Real SMS OTP Alerts</h4>
          <p class="muted">Carrier SMS gateway integration is planned; email delivery &amp; audit logs are live today.</p>
        </div>
      </div>
    </div>
  `;
  const bind = (id, path) => {
    const el = document.getElementById(id);
    if (el) el.addEventListener('click', () => navigate(path));
  };
  bind('go-dash-btn', state.user ? dashboardPathForRole(state.user.role) : '/');
  bind('go-login-btn', '/login');
  bind('go-reg-btn', '/register');
  bind('go-claim-btn', '/claim');
}

async function renderLogin(root) {
  if (!state.samples.length) {
    try {
      const data = await api('/api/auth/sample-accounts');
      state.samples = data.samples || [];
    } catch {}
  }

  root.innerHTML = `
    <div class="grid-2">
      <div class="card">
        <h2>Sign In to SWASTHYA</h2>
        <form id="login-form">
          <label for="login-email">Email</label>
          <input id="login-email" type="email" required placeholder="you@example.com" />
          <label for="login-pass">Password</label>
          <input id="login-pass" type="password" required placeholder="Enter your password" />
          <button type="submit" class="btn">Sign In</button>
        </form>
      </div>
      <div class="card">
        <h2>Sample Accounts (Demo)</h2>
        <p class="muted">All demo profiles below are clearly marked <strong>Sample</strong> and use password <code>SampleUser@2026</code>.</p>
        <div id="sample-list" class="btn-row">
          ${
            state.samples.length
              ? state.samples
                  .map(
                    (s) => `
              <button type="button" class="btn btn-secondary btn-sm sample-fill" data-email="${esc(s.email)}">
                Sample ${esc(s.role)}: ${esc(s.fullName)}
              </button>`
                  )
                  .join('')
              : '<span class="muted">No sample accounts seeded.</span>'
          }
        </div>
      </div>
    </div>
  `;

  root.querySelectorAll('.sample-fill').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.getElementById('login-email').value = btn.getAttribute('data-email');
      document.getElementById('login-pass').value = 'SampleUser@2026';
    });
  });

  document.getElementById('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const email = document.getElementById('login-email').value;
      const password = document.getElementById('login-pass').value;
      const data = await api('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      });
      state.user = data.user;
      state.profile = data.profile;
      showToast(`Signed in as ${data.user.fullName} (Login alert: ${data.loginAlertStatus})`);
      navigate(dashboardPathForRole(data.user.role));
    } catch (err) {
      showToast(err.message, true);
    }
  });
}

async function renderRegister(root) {
  root.innerHTML = `
    <div class="card">
      <h2>Register on SWASTHYA</h2>
      <p class="muted">Registration sends a mailbox verification email first. A Patient Health Card PDF is mailed <strong>only after</strong> the mailbox is verified.</p>
      <form id="register-form">
        <div class="grid-2">
          <div>
            <label for="reg-role">Account Role</label>
            <select id="reg-role">
              <option value="PATIENT">Patient</option>
              <option value="HOSPITAL">Hospital (Desk / Admin)</option>
              <option value="INSURER">Insurer</option>
            </select>
          </div>
          <div>
            <label for="reg-name">Full Name</label>
            <input id="reg-name" required placeholder="Full name" />
          </div>
        </div>
        <div class="grid-2">
          <div>
            <label for="reg-email">Email</label>
            <input id="reg-email" type="email" required placeholder="name@example.com" />
          </div>
          <div>
            <label for="reg-pass">Password (min 8 chars)</label>
            <input id="reg-pass" type="password" minlength="8" required />
          </div>
        </div>
        <div id="org-wrap" class="hidden">
          <label for="reg-org">Hospital / Insurer Organization Name</label>
          <input id="reg-org" placeholder="Organization name" />
        </div>
        <div id="kyc-wrap" class="grid-2">
          <div>
            <label for="reg-kyc-type">Optional ID Type (Last 4 only, hashed)</label>
            <select id="reg-kyc-type">
              <option value="AADHAAR">Aadhaar (Last 4 digits)</option>
              <option value="PAN">PAN (Last 4 chars)</option>
            </select>
          </div>
          <div>
            <label for="reg-kyc-last4">Last 4 Characters Only</label>
            <input id="reg-kyc-last4" maxlength="4" placeholder="e.g. 4821" />
          </div>
        </div>
        <button type="submit" class="btn">Register Account</button>
      </form>
      <div id="verify-panel" class="preview-box hidden"></div>
    </div>
  `;

  const roleEl = document.getElementById('reg-role');
  const orgWrap = document.getElementById('org-wrap');
  const kycWrap = document.getElementById('kyc-wrap');
  roleEl.addEventListener('change', () => {
    const isPatient = roleEl.value === 'PATIENT';
    orgWrap.classList.toggle('hidden', isPatient);
    kycWrap.classList.toggle('hidden', !isPatient);
  });

  document.getElementById('register-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const payload = {
        role: roleEl.value,
        fullName: document.getElementById('reg-name').value,
        email: document.getElementById('reg-email').value,
        password: document.getElementById('reg-pass').value,
        orgName: document.getElementById('reg-org').value,
        kycType: document.getElementById('reg-kyc-type').value,
        kycLast4: document.getElementById('reg-kyc-last4').value,
      };
      const res = await api('/api/auth/register', { method: 'POST', body: JSON.stringify(payload) });
      state.user = res.user;
      state.profile = res.profile;
      renderNav();
      showToast('Registered! Please verify your mailbox to unlock your Health Card PDF email.');

      const vp = document.getElementById('verify-panel');
      vp.classList.remove('hidden');
      vp.innerHTML = `
        <h3>Mailbox Verification Pending</h3>
        <p>Your account is created${res.profile ? ` with Health ID <strong>${esc(res.profile.healthId)}</strong>` : ''}. Your welcome Health Card PDF email remains queued until you verify your mailbox.</p>
        ${
          res.verificationTokenForLocalFlow
            ? `<button type="button" class="btn" id="verify-now-btn">Verify Mailbox Now</button>`
            : `<p class="muted">Check your inbox for the verification link.</p>`
        }
        <button type="button" class="btn btn-secondary" id="goto-dash-after-reg">Continue to Workspace</button>
      `;
      const vBtn = document.getElementById('verify-now-btn');
      if (vBtn) {
        vBtn.addEventListener('click', async () => {
          try {
            const vRes = await api('/api/auth/verify-email', {
              method: 'POST',
              body: JSON.stringify({ token: res.verificationTokenForLocalFlow }),
            });
            state.user = vRes.user;
            showToast('Mailbox verified! Registration Health Card PDF delivered.');
            navigate(dashboardPathForRole(state.user.role));
          } catch (err) {
            showToast(err.message, true);
          }
        });
      }
      document.getElementById('goto-dash-after-reg').addEventListener('click', () => {
        navigate(dashboardPathForRole(state.user.role));
      });
    } catch (err) {
      showToast(err.message, true);
    }
  });
}

async function renderVerifyEmail(root) {
  const params = new URLSearchParams(window.location.search);
  const token = params.get('token') || '';
  root.innerHTML = `
    <div class="card">
      <h2>Mailbox Verification</h2>
      <form id="verify-token-form">
        <label for="verify-token-input">Verification Token</label>
        <input id="verify-token-input" value="${esc(token)}" required />
        <button type="submit" class="btn">Verify Mailbox</button>
      </form>
    </div>
  `;
  document.getElementById('verify-token-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const data = await api('/api/auth/verify-email', {
        method: 'POST',
        body: JSON.stringify({ token: document.getElementById('verify-token-input').value }),
      });
      state.user = data.user;
      showToast('Mailbox verified! Registration Health Card PDF delivered.');
      navigate(dashboardPathForRole(data.user.role));
    } catch (err) {
      showToast(err.message, true);
    }
  });
}

async function renderClaim(root) {
  root.innerHTML = `
    <div class="card">
      <h2>Claim Hospital-Created Profile (/claim)</h2>
      <p class="muted">Profiles created at a hospital desk stay <strong>Pending</strong> until approved by a Super Admin. Once approved, claim your profile below using your Health ID and hashed last-4 Aadhaar/PAN.</p>
      <form id="claim-form">
        <div class="grid-2">
          <div>
            <label for="claim-hid">Health ID (SW-XXXX)</label>
            <input id="claim-hid" required placeholder="SW-XXXX" />
          </div>
          <div>
            <label for="claim-name">Full Name (optional override)</label>
            <input id="claim-name" placeholder="Your full name" />
          </div>
        </div>
        <div class="grid-2">
          <div>
            <label for="claim-kyc-type">ID Type Used at Desk</label>
            <select id="claim-kyc-type">
              <option value="AADHAAR">Aadhaar (Last 4 digits)</option>
              <option value="PAN">PAN (Last 4 chars)</option>
            </select>
          </div>
          <div>
            <label for="claim-kyc-last4">Last 4 Characters</label>
            <input id="claim-kyc-last4" maxlength="4" required placeholder="Last 4 digits/chars" />
          </div>
        </div>
        <div class="grid-2">
          <div>
            <label for="claim-email">Your Email</label>
            <input id="claim-email" type="email" required placeholder="patient@example.com" />
          </div>
          <div>
            <label for="claim-pass">Set Password (min 8 chars)</label>
            <input id="claim-pass" type="password" minlength="8" required />
          </div>
        </div>
        <button type="submit" class="btn">Claim Health Profile</button>
      </form>
      <div id="claim-verify-box" class="preview-box hidden"></div>
    </div>
  `;

  document.getElementById('claim-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const payload = {
        healthId: document.getElementById('claim-hid').value,
        fullName: document.getElementById('claim-name').value,
        kycType: document.getElementById('claim-kyc-type').value,
        kycLast4: document.getElementById('claim-kyc-last4').value,
        email: document.getElementById('claim-email').value,
        password: document.getElementById('claim-pass').value,
      };
      const res = await api('/api/auth/claim', { method: 'POST', body: JSON.stringify(payload) });
      state.user = res.user;
      state.profile = res.profile;
      renderNav();
      showToast(`Claimed Health ID ${res.profile.healthId}!`);
      if (res.verificationTokenForLocalFlow) {
        const box = document.getElementById('claim-verify-box');
        box.classList.remove('hidden');
        box.innerHTML = `
          <p>Mailbox verification email sent. Verify now to receive your Health Card PDF:</p>
          <button type="button" class="btn" id="claim-verify-btn">Verify Mailbox &amp; Open Patient Dashboard</button>
        `;
        document.getElementById('claim-verify-btn').addEventListener('click', async () => {
          const v = await api('/api/auth/verify-email', {
            method: 'POST',
            body: JSON.stringify({ token: res.verificationTokenForLocalFlow }),
          });
          state.user = v.user;
          showToast('Mailbox verified and Health Card PDF mailed.');
          navigate('/patient');
        });
      } else {
        navigate('/patient');
      }
    } catch (err) {
      showToast(err.message, true);
    }
  });
}

async function renderPatientDashboard(root) {
  if (!state.user || state.user.role !== 'PATIENT') {
    navigate('/login');
    return;
  }
  const [profData, recData, conData, histData, storData] = await Promise.all([
    api('/api/patient/profile'),
    api('/api/patient/records'),
    api('/api/patient/consents'),
    api('/api/patient/access-history'),
    api('/api/patient/storage'),
  ]);

  const allowedTabs = ['overview', 'records', 'consents', 'history', 'account'];
  const tab = allowedTabs.includes(state.activeTab) ? state.activeTab : 'overview';
  const pct = Math.min(100, Math.round((storData.storageUsedBytes / storData.storageQuotaBytes) * 1000) / 10);

  root.innerHTML = `
    <div class="tabs">
      <button class="tab-btn ${tab === 'overview' ? 'active' : ''}" data-tab="overview">Health Card &amp; Storage</button>
      <button class="tab-btn ${tab === 'records' ? 'active' : ''}" data-tab="records">Records Timeline (${recData.records.length})</button>
      <button class="tab-btn ${tab === 'consents' ? 'active' : ''}" data-tab="consents">Consents (${conData.consents.length})</button>
      <button class="tab-btn ${tab === 'history' ? 'active' : ''}" data-tab="history">Access History (${histData.logs.length})</button>
      <button class="tab-btn ${tab === 'account' ? 'active' : ''}" data-tab="account">Export &amp; Delete</button>
    </div>

    <div id="patient-tab-body"></div>
  `;

  root.querySelectorAll('.tab-btn').forEach((b) => {
    b.addEventListener('click', () => {
      state.activeTab = b.getAttribute('data-tab');
      renderPatientDashboard(root);
    });
  });

  const body = document.getElementById('patient-tab-body');

  if (tab === 'overview') {
    body.innerHTML = `
      <div class="card health-card">
        <div>
          <span class="badge">Digital Health Card &middot; Not Government-Issued</span>
          <div class="health-id-big">${esc(profData.profile.healthId)}</div>
          <div><strong>${esc(profData.profile.fullName)}</strong></div>
          <div class="muted">${esc(state.user.email)} &middot; Mailbox: <strong>${state.user.mailboxVerified ? 'Verified' : 'Unverified'}</strong></div>
          <div class="btn-row" style="margin-top:12px;">
            <a class="btn" href="/api/patient/card.pdf" target="_blank" rel="noopener">Download Health Card PDF</a>
          </div>
        </div>
        <div class="qr-box">
          <img src="${esc(profData.qr.dataUrl)}" alt="QR code for ${esc(profData.profile.healthId)}" />
          <div class="muted" style="text-align:center;">Signed QR</div>
        </div>
      </div>

      <div class="card">
        <h3>Storage Usage (1 GB Quota &amp; Lossless Compression)</h3>
        <p>${fmtBytes(storData.storageUsedBytes)} used of ${fmtBytes(storData.storageQuotaBytes)} (${pct}%) &middot; Compressed files: <strong>${storData.compressedCount}</strong> &middot; Saved: <strong>${fmtBytes(storData.bytesSaved)}</strong></p>
        <div class="progress-track"><div class="progress-fill" style="width:${Math.max(2, pct)}%"></div></div>
        <button type="button" class="btn btn-secondary btn-sm" id="compress-idle-btn">Run Lossless Compression on Idle Files</button>
      </div>

      <div class="card">
        <h3>Planned Integrations</h3>
        <div class="btn-row">
          ${profData.plannedIntegrations.map((p) => `<span class="badge badge-planned">${esc(p.name)}: ${esc(p.status)}</span>`).join('')}
        </div>
      </div>
    `;
    document.getElementById('compress-idle-btn').addEventListener('click', async () => {
      try {
        const res = await api('/api/patient/storage/compress', {
          method: 'POST',
          body: JSON.stringify({ force: true }),
        });
        showToast(`Lossless compression complete: ${res.compressedCount} file(s), saved ${fmtBytes(res.bytesSaved)}.`);
        renderPatientDashboard(root);
      } catch (err) {
        showToast(err.message, true);
      }
    });
  }

  if (tab === 'records') {
    body.innerHTML = `
      <div class="card">
        <h3>Upload Medical Record</h3>
        <form id="patient-upload-form">
          <div class="grid-2">
            <div>
              <label for="rec-title">Record Title</label>
              <input id="rec-title" required placeholder="e.g. Complete Blood Count" />
            </div>
            <div>
              <label for="rec-type">Record Type</label>
              <select id="rec-type">
                ${RECORD_TYPES.map((t) => `<option value="${t}">${t}</option>`).join('')}
              </select>
            </div>
          </div>
          <label for="rec-file">Upload File (PDF, Image, Text)</label>
          <input id="rec-file" type="file" />
          <label for="rec-text">Or Paste Summary Text</label>
          <textarea id="rec-text" rows="3" placeholder="Optional plain text report content..."></textarea>
          <button type="submit" class="btn">Upload to My Timeline</button>
        </form>
      </div>

      <div class="card">
        <h3>Records Timeline</h3>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Title</th><th>Type</th><th>Source</th><th>Size / Compression</th><th>Uploaded</th><th>Action</th></tr></thead>
            <tbody>
              ${
                recData.records.length
                  ? recData.records
                      .map(
                        (r) => `
                  <tr>
                    <td><strong>${esc(r.title)}</strong><br><span class="muted">${esc(r.fileName)}</span></td>
                    <td><span class="badge">${esc(r.recordType)}</span></td>
                    <td>${esc(r.sourceLabel)}</td>
                    <td>${fmtBytes(r.storedSizeBytes)} (${esc(r.compression)})</td>
                    <td>${esc(new Date(r.createdAt).toLocaleString())}</td>
                    <td><a class="btn btn-secondary btn-sm" href="/api/patient/records/${esc(r.id)}/download">Download</a></td>
                  </tr>`
                      )
                      .join('')
                  : '<tr><td colspan="6" class="muted">No records uploaded yet.</td></tr>'
              }
            </tbody>
          </table>
        </div>
      </div>
    `;
    document.getElementById('patient-upload-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const fd = new FormData();
        fd.append('title', document.getElementById('rec-title').value);
        fd.append('recordType', document.getElementById('rec-type').value);
        const fileEl = document.getElementById('rec-file');
        if (fileEl.files[0]) {
          fd.append('file', fileEl.files[0]);
        } else {
          fd.append('textContent', document.getElementById('rec-text').value);
        }
        await api('/api/patient/records', { method: 'POST', body: fd });
        showToast('Record uploaded to your timeline.');
        renderPatientDashboard(root);
      } catch (err) {
        showToast(err.message, true);
      }
    });
  }

  if (tab === 'consents') {
    body.innerHTML = `
      <div class="card">
        <h3>Consent Requests &amp; Active Permissions</h3>
        <p class="muted">Nothing is visible to insurers (or hospitals beyond their own uploads) without your active approval. Revoking cuts access immediately.</p>
        ${
          conData.consents.length
            ? conData.consents
                .map(
                  (c) => `
            <div class="stat-tile" style="margin-bottom:12px;">
              <div class="btn-row" style="justify-content:space-between;">
                <strong>${esc(c.granteeName)} (${esc(c.granteeRole)})</strong>
                <span class="badge ${c.status === 'REVOKED' || c.status === 'DECLINED' ? 'badge-danger' : ''}">${esc(c.status)}</span>
              </div>
              <div class="muted">Purpose: ${esc(c.purpose)} &middot; Requested types: ${esc((c.requestedRecordTypes || []).join(', '))}</div>
              <div class="muted">Allowed types: ${esc((c.allowedRecordTypes || []).join(', '))} &middot; Expires: ${c.expiresAt ? esc(new Date(c.expiresAt).toLocaleString()) : 'Not active'}</div>
              <div class="checkbox-row" style="margin-top:8px;" data-consent-types="${esc(c.id)}">
                ${RECORD_TYPES.map(
                  (t) => `<label class="checkbox-pill"><input type="checkbox" value="${t}" ${(c.allowedRecordTypes || []).includes(t) ? 'checked' : ''} /> ${t}</label>`
                ).join('')}
              </div>
              <div class="btn-row">
                <button class="btn btn-sm con-action" data-id="${esc(c.id)}" data-act="APPROVE">Approve</button>
                <button class="btn btn-secondary btn-sm con-action" data-id="${esc(c.id)}" data-act="NARROW">Narrow &amp; Approve (24h)</button>
                <button class="btn btn-secondary btn-sm con-action" data-id="${esc(c.id)}" data-act="DECLINE">Decline</button>
                <button class="btn btn-danger btn-sm con-action" data-id="${esc(c.id)}" data-act="REVOKE">Revoke Now</button>
              </div>
            </div>`
                )
                .join('')
            : '<p class="muted">No consent requests yet.</p>'
        }
      </div>
    `;
    body.querySelectorAll('.con-action').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          const id = btn.getAttribute('data-id');
          const action = btn.getAttribute('data-act');
          const checks = Array.from(body.querySelectorAll(`[data-consent-types="${id}"] input:checked`)).map((x) => x.value);
          await api(`/api/patient/consents/${id}`, {
            method: 'PATCH',
            body: JSON.stringify({
              action,
              allowedRecordTypes: checks,
              durationHours: action === 'NARROW' ? 24 : undefined,
            }),
          });
          showToast(`Consent ${action.toLowerCase()}d.`);
          renderPatientDashboard(root);
        } catch (err) {
          showToast(err.message, true);
        }
      });
    });
  }

  if (tab === 'history') {
    body.innerHTML = `
      <div class="card">
        <div class="btn-row" style="justify-content:space-between;">
          <h3>Access &amp; Audit History</h3>
          <span class="badge">${histData.chainIntegrity.valid ? 'Hash Chain Valid' : 'Hash Chain Broken'} (${histData.chainIntegrity.total} entries)</span>
        </div>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Seq</th><th>Time</th><th>Actor Role</th><th>Action</th><th>Entry Hash</th></tr></thead>
            <tbody>
              ${histData.logs
                .map(
                  (l) => `
                <tr>
                  <td>#${esc(l.seq)}</td>
                  <td>${esc(new Date(l.timestamp).toLocaleString())}</td>
                  <td>${esc(l.actorRole)}</td>
                  <td><strong>${esc(l.action)}</strong></td>
                  <td><code>${esc(String(l.entryHash).slice(0, 16))}...</code></td>
                </tr>`
                )
                .join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;
  }

  if (tab === 'account') {
    body.innerHTML = `
      <div class="grid-2">
        <div class="card">
          <h3>Self-Service Data Export</h3>
          <p class="muted">Download a complete JSON bundle of your Health ID profile, medical records, consents, and access history.</p>
          <a class="btn" href="/api/patient/export" target="_blank" rel="noopener">Export All My Data (JSON)</a>
        </div>
        <div class="card">
          <h3>Delete Account</h3>
          <p class="muted">Permanently deletes your medical record blobs, revokes all active consents, and closes your account. Type <code>DELETE</code> to confirm.</p>
          <input id="delete-confirm-input" placeholder="Type DELETE" />
          <button type="button" class="btn btn-danger" id="delete-account-btn">Delete My Account</button>
        </div>
      </div>
    `;
    document.getElementById('delete-account-btn').addEventListener('click', async () => {
      try {
        const confirmVal = document.getElementById('delete-confirm-input').value;
        await api('/api/patient/account', {
          method: 'DELETE',
          body: JSON.stringify({ confirm: confirmVal }),
        });
        state.user = null;
        state.profile = null;
        showToast('Your account and record blobs have been deleted.');
        navigate('/');
      } catch (err) {
        showToast(err.message, true);
      }
    });
  }
}

async function renderHospitalDashboard(root) {
  if (!state.user || state.user.role !== 'HOSPITAL') {
    navigate('/login');
    return;
  }
  const [metrics, uploadsData, consentsData] = await Promise.all([
    api('/api/hospital/metrics'),
    api('/api/hospital/uploads'),
    api('/api/hospital/consents'),
  ]);

  root.innerHTML = `
    <div class="card">
      <h2>Hospital Desk &amp; Admin Workspace</h2>
      <p class="muted">${esc(state.user.orgName || state.user.fullName)} &middot; Visibility Rule: Hospitals see <strong>only their own uploads</strong> unless explicit patient consent is active.</p>
      <div class="grid-4">
        <div class="stat-tile"><strong>${metrics.ownUploadsCount}</strong><span>Own Uploads</span></div>
        <div class="stat-tile"><strong>${metrics.deskProfilesCreated}</strong><span>Desk Profiles Created</span></div>
        <div class="stat-tile"><strong>${metrics.pendingApprovals}</strong><span>Pending Super Admin</span></div>
        <div class="stat-tile"><strong>${metrics.consentsActive}</strong><span>Active Consents</span></div>
      </div>
    </div>

    <div class="grid-2">
      <div class="card">
        <h3>Search Patient by SWASTHYA ID</h3>
        <form id="hosp-search-form" class="btn-row">
          <input id="hosp-search-hid" placeholder="SW-XXXX" required style="flex:1;margin:0;" />
          <button type="submit" class="btn">Search</button>
        </form>
        <div id="hosp-search-result" style="margin-top:12px;"></div>
      </div>

      <div class="card">
        <h3>Create New Patient Profile (Pending Approval)</h3>
        <p class="muted">Enter only the <strong>last 4 digits</strong> of Aadhaar or PAN (hashed; never stored in full). New profiles remain <strong>Pending</strong> until Super Admin approval and are never marked government verified.</p>
        <form id="hosp-create-patient-form">
          <label for="hp-name">Patient Full Name</label>
          <input id="hp-name" required placeholder="Patient name" />
          <label for="hp-email">Patient Email (for approval notice)</label>
          <input id="hp-email" type="email" placeholder="patient@example.com" />
          <div class="grid-2">
            <div>
              <label for="hp-kyc-type">ID Type</label>
              <select id="hp-kyc-type">
                <option value="AADHAAR">Aadhaar (Last 4 digits)</option>
                <option value="PAN">PAN (Last 4 chars)</option>
              </select>
            </div>
            <div>
              <label for="hp-kyc-last4">Last 4 Characters Only</label>
              <input id="hp-kyc-last4" maxlength="4" required placeholder="1234" />
            </div>
          </div>
          <button type="submit" class="btn">Create Pending Profile</button>
        </form>
      </div>
    </div>

    <div class="grid-2">
      <div class="card">
        <h3>Upload Report to Patient Profile</h3>
        <form id="hosp-upload-form">
          <div class="grid-2">
            <div>
              <label for="hu-hid">Patient Health ID</label>
              <input id="hu-hid" required placeholder="SW-XXXX" />
            </div>
            <div>
              <label for="hu-type">Record Type</label>
              <select id="hu-type">${RECORD_TYPES.map((t) => `<option value="${t}">${t}</option>`).join('')}</select>
            </div>
          </div>
          <label for="hu-title">Report Title</label>
          <input id="hu-title" required placeholder="e.g. Cardiology Discharge Summary" />
          <label for="hu-file">File Upload</label>
          <input id="hu-file" type="file" />
          <label for="hu-text">Or Report Summary Text</label>
          <textarea id="hu-text" rows="2" placeholder="Optional discharge summary text..."></textarea>
          <button type="submit" class="btn">Upload Report</button>
        </form>
      </div>

      <div class="card">
        <h3>Request Patient Consent (Beyond Own Uploads)</h3>
        <form id="hosp-consent-form">
          <div class="grid-2">
            <div>
              <label for="hc-hid">Patient Health ID</label>
              <input id="hc-hid" required placeholder="SW-XXXX" />
            </div>
            <div>
              <label for="hc-hours">Duration (hours)</label>
              <input id="hc-hours" type="number" min="1" max="8760" value="48" required />
            </div>
          </div>
          <label for="hc-purpose">Clinical Purpose</label>
          <input id="hc-purpose" required placeholder="e.g. Pre-surgery diagnostic history review" />
          <div class="checkbox-row" id="hc-types">
            ${RECORD_TYPES.map((t) => `<label class="checkbox-pill"><input type="checkbox" value="${t}" checked /> ${t}</label>`).join('')}
          </div>
          <button type="submit" class="btn">Send Consent Request</button>
        </form>
      </div>
    </div>

    <div class="card">
      <h3>Own Hospital Uploads &amp; Consent Status</h3>
      <div class="grid-2">
        <div class="table-wrap">
          <table>
            <thead><tr><th>Health ID</th><th>Title</th><th>Type</th><th>Action</th></tr></thead>
            <tbody>
              ${
                uploadsData.records.length
                  ? uploadsData.records
                      .map(
                        (r) => `
                  <tr>
                    <td><strong>${esc(r.healthId)}</strong></td>
                    <td>${esc(r.title)}</td>
                    <td><span class="badge">${esc(r.recordType)}</span></td>
                    <td><a class="btn btn-secondary btn-sm" href="/api/hospital/records/${esc(r.id)}/download">Download</a></td>
                  </tr>`
                      )
                      .join('')
                  : '<tr><td colspan="4" class="muted">No hospital uploads yet.</td></tr>'
              }
            </tbody>
          </table>
        </div>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Purpose</th><th>Status</th><th>Allowed Types</th></tr></thead>
            <tbody>
              ${
                consentsData.consents.length
                  ? consentsData.consents
                      .map(
                        (c) => `
                  <tr>
                    <td>${esc(c.purpose)}</td>
                    <td><span class="badge">${esc(c.status)}</span></td>
                    <td>${esc((c.allowedRecordTypes || []).join(', '))}</td>
                  </tr>`
                      )
                      .join('')
                  : '<tr><td colspan="3" class="muted">No consent requests sent yet.</td></tr>'
              }
            </tbody>
          </table>
        </div>
      </div>
    </div>
  `;

  document.getElementById('hosp-search-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const hid = document.getElementById('hosp-search-hid').value;
      const data = await api(`/api/hospital/patients/search?healthId=${encodeURIComponent(hid)}`);
      document.getElementById('hosp-search-result').innerHTML = `
        <div class="stat-tile">
          <div><strong>${esc(data.patient.healthId)}</strong> &mdash; ${esc(data.patient.fullName)} <span class="badge">${esc(data.patient.status)}</span></div>
          <div class="muted" style="margin-top:6px;">Visible records (own uploads + active consents): <strong>${data.visibleRecords.length}</strong></div>
          <ul>
            ${data.visibleRecords.map((r) => `<li>${esc(r.title)} (${esc(r.recordType)}) &mdash; ${esc(r.sourceLabel)}</li>`).join('')}
          </ul>
        </div>
      `;
    } catch (err) {
      showToast(err.message, true);
    }
  });

  document.getElementById('hosp-create-patient-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const data = await api('/api/hospital/patients', {
        method: 'POST',
        body: JSON.stringify({
          fullName: document.getElementById('hp-name').value,
          contactEmail: document.getElementById('hp-email').value || undefined,
          kycType: document.getElementById('hp-kyc-type').value,
          kycLast4: document.getElementById('hp-kyc-last4').value,
        }),
      });
      showToast(`Created Pending profile ${data.profile.healthId}. Awaiting Super Admin approval.`);
      renderHospitalDashboard(root);
    } catch (err) {
      showToast(err.message, true);
    }
  });

  document.getElementById('hosp-upload-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const fd = new FormData();
      fd.append('healthId', document.getElementById('hu-hid').value);
      fd.append('recordType', document.getElementById('hu-type').value);
      fd.append('title', document.getElementById('hu-title').value);
      const fileEl = document.getElementById('hu-file');
      if (fileEl.files[0]) fd.append('file', fileEl.files[0]);
      else fd.append('textContent', document.getElementById('hu-text').value);
      await api('/api/hospital/records', { method: 'POST', body: fd });
      showToast('Hospital report uploaded.');
      renderHospitalDashboard(root);
    } catch (err) {
      showToast(err.message, true);
    }
  });

  document.getElementById('hosp-consent-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const types = Array.from(document.querySelectorAll('#hc-types input:checked')).map((x) => x.value);
      await api('/api/hospital/consents/request', {
        method: 'POST',
        body: JSON.stringify({
          healthId: document.getElementById('hc-hid').value,
          purpose: document.getElementById('hc-purpose').value,
          durationHours: Number(document.getElementById('hc-hours').value),
          recordTypes: types,
        }),
      });
      showToast('Consent request sent to patient.');
      renderHospitalDashboard(root);
    } catch (err) {
      showToast(err.message, true);
    }
  });
}

async function renderInsurerDashboard(root) {
  if (!state.user || state.user.role !== 'INSURER') {
    navigate('/login');
    return;
  }
  const [consentsData, recordsData] = await Promise.all([
    api('/api/insurer/consents'),
    api('/api/insurer/records'),
  ]);

  root.innerHTML = `
    <div class="card">
      <h2>Insurer Portal</h2>
      <p class="muted">${esc(state.user.orgName || state.user.fullName)} &middot; Insurers see <strong>only the document list approved by the patient</strong>, nothing else.</p>
    </div>

    <div class="grid-2">
      <div class="card">
        <h3>Request Patient Consent</h3>
        <form id="ins-consent-form">
          <div class="grid-2">
            <div>
              <label for="ic-hid">Patient Health ID</label>
              <input id="ic-hid" required placeholder="SW-XXXX" />
            </div>
            <div>
              <label for="ic-hours">Duration (hours)</label>
              <input id="ic-hours" type="number" min="1" max="8760" value="72" required />
            </div>
          </div>
          <label for="ic-purpose">Claim Purpose</label>
          <input id="ic-purpose" required placeholder="e.g. Hospitalization claim adjudication" />
          <div class="checkbox-row" id="ic-types">
            ${RECORD_TYPES.map((t) => `<label class="checkbox-pill"><input type="checkbox" value="${t}" checked /> ${t}</label>`).join('')}
          </div>
          <button type="submit" class="btn">Request Consent</button>
        </form>
      </div>

      <div class="card">
        <h3>Consent Request Statuses</h3>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Purpose</th><th>Status</th><th>Allowed Types</th><th>Expires</th></tr></thead>
            <tbody>
              ${
                consentsData.consents.length
                  ? consentsData.consents
                      .map(
                        (c) => `
                  <tr>
                    <td>${esc(c.purpose)}</td>
                    <td><span class="badge ${c.status === 'REVOKED' ? 'badge-danger' : ''}">${esc(c.status)}</span></td>
                    <td>${esc((c.allowedRecordTypes || []).join(', '))}</td>
                    <td>${c.expiresAt ? esc(new Date(c.expiresAt).toLocaleString()) : '—'}</td>
                  </tr>`
                      )
                      .join('')
                  : '<tr><td colspan="4" class="muted">No consent requests yet.</td></tr>'
              }
            </tbody>
          </table>
        </div>
      </div>
    </div>

    <div class="card">
      <h3>Patient-Approved Documents (${recordsData.records.length})</h3>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Health ID</th><th>Title</th><th>Type</th><th>Source</th><th>Action</th></tr></thead>
          <tbody>
            ${
              recordsData.records.length
                ? recordsData.records
                    .map(
                      (r) => `
                <tr>
                  <td><strong>${esc(r.healthId)}</strong></td>
                  <td>${esc(r.title)}</td>
                  <td><span class="badge">${esc(r.recordType)}</span></td>
                  <td>${esc(r.sourceLabel)}</td>
                  <td><a class="btn btn-secondary btn-sm" href="/api/insurer/records/${esc(r.id)}/download">Download</a></td>
                </tr>`
                    )
                    .join('')
                : '<tr><td colspan="5" class="muted">No approved documents available. Ask the patient to approve a consent request.</td></tr>'
            }
          </tbody>
        </table>
      </div>
    </div>
  `;

  document.getElementById('ins-consent-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const types = Array.from(document.querySelectorAll('#ic-types input:checked')).map((x) => x.value);
      await api('/api/insurer/consents/request', {
        method: 'POST',
        body: JSON.stringify({
          healthId: document.getElementById('ic-hid').value,
          purpose: document.getElementById('ic-purpose').value,
          durationHours: Number(document.getElementById('ic-hours').value),
          recordTypes: types,
        }),
      });
      showToast('Consent request submitted.');
      renderInsurerDashboard(root);
    } catch (err) {
      showToast(err.message, true);
    }
  });
}

async function renderAdminDashboard(root) {
  if (!state.user || state.user.role !== 'ADMIN') {
    navigate('/login');
    return;
  }
  const [metrics, pendingData, usersData, emailData, tplData] = await Promise.all([
    api('/api/admin/metrics'),
    api('/api/admin/pending-profiles'),
    api('/api/admin/users'),
    api('/api/admin/email-logs'),
    api('/api/admin/email-templates'),
  ]);

  const allowedTabs = ['approvals', 'emails', 'users'];
  const tab = allowedTabs.includes(state.activeTab) ? state.activeTab : 'approvals';

  root.innerHTML = `
    <div class="card">
      <h2>Super Admin Console</h2>
      <div class="grid-4">
        <div class="stat-tile"><strong>${metrics.usersTotal}</strong><span>Active Users</span></div>
        <div class="stat-tile"><strong>${metrics.profiles.pending}</strong><span>Pending Profiles</span></div>
        <div class="stat-tile"><strong>${metrics.activeConsents}</strong><span>Active Consents</span></div>
        <div class="stat-tile"><strong>${metrics.emailTotals.delivered}</strong><span>Delivered Emails</span></div>
      </div>
    </div>

    <div class="tabs">
      <button class="tab-btn ${tab === 'approvals' ? 'active' : ''}" data-tab="approvals">Pending Profiles (${pendingData.profiles.length})</button>
      <button class="tab-btn ${tab === 'emails' ? 'active' : ''}" data-tab="emails">Email Logs &amp; Templates (${emailData.logs.length})</button>
      <button class="tab-btn ${tab === 'users' ? 'active' : ''}" data-tab="users">Users (${usersData.users.length})</button>
    </div>

    <div id="admin-tab-body"></div>
  `;

  root.querySelectorAll('.tab-btn').forEach((b) => {
    b.addEventListener('click', () => {
      state.activeTab = b.getAttribute('data-tab');
      renderAdminDashboard(root);
    });
  });

  const body = document.getElementById('admin-tab-body');

  if (tab === 'approvals') {
    body.innerHTML = `
      <div class="card">
        <h3>Hospital-Created Profiles Pending Approval</h3>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Health ID</th><th>Patient Name</th><th>Created By</th><th>ID Type (Hashed Last 4)</th><th>Action</th></tr></thead>
            <tbody>
              ${
                pendingData.profiles.length
                  ? pendingData.profiles
                      .map(
                        (p) => `
                  <tr>
                    <td><strong>${esc(p.healthId)}</strong></td>
                    <td>${esc(p.fullName)}</td>
                    <td>${esc(p.createdByHospitalName || p.createdByHospitalId)}</td>
                    <td>${esc(p.kycType)} (hashed)</td>
                    <td class="btn-row">
                      <button class="btn btn-sm adm-approve" data-id="${esc(p.id)}">Approve</button>
                      <button class="btn btn-danger btn-sm adm-reject" data-id="${esc(p.id)}">Reject</button>
                    </td>
                  </tr>`
                      )
                      .join('')
                  : '<tr><td colspan="5" class="muted">No pending profiles.</td></tr>'
              }
            </tbody>
          </table>
        </div>
      </div>
    `;
    body.querySelectorAll('.adm-approve').forEach((b) => {
      b.addEventListener('click', async () => {
        await api(`/api/admin/pending-profiles/${b.getAttribute('data-id')}/approve`, { method: 'POST' });
        showToast('Profile approved for self-claim (/claim).');
        renderAdminDashboard(root);
      });
    });
    body.querySelectorAll('.adm-reject').forEach((b) => {
      b.addEventListener('click', async () => {
        await api(`/api/admin/pending-profiles/${b.getAttribute('data-id')}/reject`, { method: 'POST' });
        showToast('Profile rejected.');
        renderAdminDashboard(root);
      });
    });
  }

  if (tab === 'emails') {
    body.innerHTML = `
      <div class="card">
        <h3>Email Totals</h3>
        <div class="btn-row">
          <span class="badge">Queued: ${emailData.totals.queued}</span>
          <span class="badge">Sent: ${emailData.totals.sent}</span>
          <span class="badge badge-dark">Delivered: ${emailData.totals.delivered}</span>
          <span class="badge badge-danger">Failed: ${emailData.totals.failed}</span>
          <span class="badge badge-danger">Bounced: ${emailData.totals.bounced}</span>
          <span class="badge">Deduped: ${emailData.totals.deduped}</span>
        </div>
      </div>

      <div class="card">
        <h3>Email Templates (Toggle &amp; Safe Preview)</h3>
        <p class="muted">Previews never contain real verification links.</p>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Template</th><th>Status</th><th>Actions</th></tr></thead>
            <tbody>
              ${tplData.templates
                .map(
                  (t) => `
                <tr>
                  <td><strong>${esc(t.name)}</strong><br><span class="muted">${esc(t.description)}</span></td>
                  <td><span class="badge ${t.enabled ? '' : 'badge-danger'}">${t.enabled ? 'Enabled' : 'Disabled'}</span></td>
                  <td class="btn-row">
                    <button class="btn btn-secondary btn-sm tpl-toggle" data-key="${esc(t.key)}" data-next="${!t.enabled}">${t.enabled ? 'Turn Off' : 'Turn On'}</button>
                    <button class="btn btn-sm tpl-preview" data-key="${esc(t.key)}">Safe Preview</button>
                  </td>
                </tr>`
                )
                .join('')}
            </tbody>
          </table>
        </div>
        <div id="email-preview-area" class="preview-box hidden"></div>
      </div>

      <div class="card">
        <h3>Email Delivery Log</h3>
        <div class="table-wrap">
          <table>
            <thead><tr><th>To</th><th>Template</th><th>Status</th><th>Attempts</th><th>PDF</th><th>Actions</th></tr></thead>
            <tbody>
              ${emailData.logs
                .map(
                  (j) => `
                <tr>
                  <td>${esc(j.toEmail)}</td>
                  <td><code>${esc(j.templateKey)}</code></td>
                  <td><span class="badge ${j.status === 'failed' || j.status === 'bounced' ? 'badge-danger' : ''}">${esc(j.status)}</span></td>
                  <td>${esc(j.attempts)}/${esc(j.maxAttempts)}</td>
                  <td>${j.hasHealthCardPdf ? 'Yes (Gated)' : 'No'}</td>
                  <td class="btn-row">
                    <button class="btn btn-secondary btn-sm eml-retry" data-id="${esc(j.id)}">Retry</button>
                    <button class="btn btn-secondary btn-sm eml-resend" data-id="${esc(j.id)}">Resend</button>
                  </td>
                </tr>`
                )
                .join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;

    body.querySelectorAll('.tpl-toggle').forEach((b) => {
      b.addEventListener('click', async () => {
        await api(`/api/admin/email-templates/${b.getAttribute('data-key')}`, {
          method: 'PATCH',
          body: JSON.stringify({ enabled: b.getAttribute('data-next') === 'true' }),
        });
        showToast('Template setting updated.');
        renderAdminDashboard(root);
      });
    });

    body.querySelectorAll('.tpl-preview').forEach((b) => {
      b.addEventListener('click', async () => {
        const res = await api(`/api/admin/email-preview/${b.getAttribute('data-key')}`);
        const area = document.getElementById('email-preview-area');
        area.classList.remove('hidden');
        area.innerHTML = `
          <h4>Preview: ${esc(res.preview.subject)}</h4>
          <p class="muted">Contains real verification links: <strong>${esc(String(res.preview.containsRealVerificationLinks))}</strong></p>
          <p>${esc(res.preview.text)}</p>
        `;
      });
    });

    body.querySelectorAll('.eml-retry').forEach((b) => {
      b.addEventListener('click', async () => {
        const res = await api(`/api/admin/email-logs/${b.getAttribute('data-id')}/retry`, { method: 'POST' });
        showToast(`Retry result: ${res.job.status}`);
        renderAdminDashboard(root);
      });
    });

    body.querySelectorAll('.eml-resend').forEach((b) => {
      b.addEventListener('click', async () => {
        const res = await api(`/api/admin/email-logs/${b.getAttribute('data-id')}/resend`, { method: 'POST' });
        showToast(`Resend queued/processed: ${res.job.status}`);
        renderAdminDashboard(root);
      });
    });
  }

  if (tab === 'users') {
    body.innerHTML = `
      <div class="card">
        <h3>Platform Users</h3>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Mailbox</th><th>Tag</th></tr></thead>
            <tbody>
              ${usersData.users
                .map(
                  (u) => `
                <tr>
                  <td>${esc(u.fullName)}</td>
                  <td>${esc(u.email)}</td>
                  <td><span class="badge">${esc(u.role)}</span></td>
                  <td>${u.mailboxVerified ? 'Verified' : 'Unverified'}</td>
                  <td>${u.isSample ? '<span class="badge">Sample</span>' : 'Live'}</td>
                </tr>`
                )
                .join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;
  }
}

async function renderRoute() {
  renderNav();
  const root = document.getElementById('app-root');
  const path = window.location.pathname;
  try {
    if (path === '/login') return await renderLogin(root);
    if (path === '/register') return await renderRegister(root);
    if (path === '/verify-email') return await renderVerifyEmail(root);
    if (path === '/claim') return await renderClaim(root);
    if (path === '/patient') return await renderPatientDashboard(root);
    if (path === '/hospital') return await renderHospitalDashboard(root);
    if (path === '/insurer') return await renderInsurerDashboard(root);
    if (path === '/admin') return await renderAdminDashboard(root);
    return await renderLanding(root);
  } catch (err) {
    root.innerHTML = `<div class="card"><h3>Error</h3><p class="muted">${esc(err.message)}</p></div>`;
  }
}

async function boot() {
  document.getElementById('nav-toggle').addEventListener('click', () => {
    const nav = document.getElementById('main-nav');
    const open = nav.classList.toggle('open');
    document.getElementById('nav-toggle').setAttribute('aria-expanded', String(open));
  });

  window.addEventListener('popstate', renderRoute);

  try {
    const me = await api('/api/auth/me');
    state.user = me.user;
    state.profile = me.profile;
  } catch {
    state.user = null;
  }
  await renderRoute();
}

boot();
