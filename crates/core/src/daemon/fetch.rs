//! Fetch (doc 21) in the app: Start's "Get the app" (`intake.fetch`), the ways and their check
//! (Settings › Tools), and the store accounts (Settings › Accounts). Accounts are set only from
//! the user's window (`rpc::UI_ONLY`) and kept in the OS keychain; agents fetch with
//! `mosim ref fetch`, which reads them there and never shows them.

use std::sync::Arc;

use mosim_intake::fetch::{self, AccountKind, WayInfo};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::handlers::blocking;
use super::project::ProjectHandle;
use super::{Daemon, RpcResult, rpc_error};
use crate::api::{Empty, RpcErrorCode};
use crate::keys::fetch_name;

fn invalid(msg: impl Into<String>) -> crate::api::RpcError {
    rpc_error(RpcErrorCode::Invalid, msg)
}

/// Which store accounts are set (never their secrets).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct FetchAccounts {
    /// The Google account's email.
    #[ts(optional)]
    pub google: Option<String>,
    /// The Apple ID.
    #[ts(optional)]
    pub apple: Option<String>,
    /// Whether `ipatool` is installed (Apple sign-in needs it).
    pub ipatool: bool,
}

/// `accounts.google`: what "Sign in with Google" read from Google's page.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct GoogleSignInParams {
    pub email: String,
    /// `EmbeddedSetup`'s one-time `oauth_token` cookie (`oauth2_4/…`).
    pub oauth_token: String,
}

/// `accounts.apple`: email and password, then (when Apple asks) the code it sent.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields)]
pub struct AppleSignInParams {
    pub email: String,
    pub password: String,
    pub code: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct AppleSignIn {
    pub accounts: FetchAccounts,
    /// Apple sent a code to the user's devices: send it with the same email and password.
    pub code_needed: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct AccountKindParams {
    pub kind: AccountKind,
}

impl Daemon {
    /// Resolves new links in the background (free, no download), so Start shows the stores
    /// each one is on.
    pub(super) fn spawn_resolve(self: &Arc<Self>, handle: &Arc<ProjectHandle>, ids: Vec<String>) {
        if ids.is_empty() {
            return;
        }
        let daemon = Arc::clone(self);
        let handle = Arc::clone(handle);
        tokio::spawn(async move {
            let project = handle.project();
            let _ = blocking(move || {
                for id in ids {
                    if let Err(e) = fetch::resolve_source(&project, &id, &fetch::resolve::Curl) {
                        tracing::debug!(source = id, err = %e, "resolve failed");
                    }
                }
                Ok(())
            })
            .await;
            daemon.publish_intake(&handle).await;
        });
    }

    pub(crate) async fn fetch_ways(self: &Arc<Self>, _: Empty) -> RpcResult<Vec<WayInfo>> {
        blocking(|| Ok(fetch::ways(&fetch::Ctx::system()))).await
    }

    /// Runs every way's cheap probe (a details call, no download).
    pub(crate) async fn fetch_check(self: &Arc<Self>, _: Empty) -> RpcResult<Vec<WayInfo>> {
        blocking(|| Ok(fetch::check(&fetch::Ctx::system()))).await
    }

    fn fetch_accounts(&self) -> FetchAccounts {
        use mosim_intake::fetch::Accounts;
        FetchAccounts {
            google: Accounts::get(&self.keys, AccountKind::Google).map(|a| a.email),
            apple: Accounts::get(&self.keys, AccountKind::Apple).map(|a| a.email),
            ipatool: mosim_intake::tools::locate("ipatool").is_some(),
        }
    }

    pub(crate) async fn accounts_state(self: &Arc<Self>, _: Empty) -> RpcResult<FetchAccounts> {
        let daemon = Arc::clone(self);
        blocking(move || Ok(daemon.fetch_accounts())).await
    }

    /// Exchanges Google's one-time token for the AAS token and keeps it in the keychain.
    pub(crate) async fn accounts_google(
        self: &Arc<Self>,
        params: GoogleSignInParams,
    ) -> RpcResult<FetchAccounts> {
        let daemon = Arc::clone(self);
        blocking(move || {
            let token = fetch::play_account::aas_token(&params.email, &params.oauth_token)
                .map_err(invalid)?;
            let value = serde_json::json!({ "email": params.email.trim(), "token": token });
            daemon
                .keys
                .set(fetch_name(AccountKind::Google), &value.to_string())
                .map_err(invalid)?;
            Ok(daemon.fetch_accounts())
        })
        .await
    }

    /// Signs ipatool in (it keeps the session); Mosim keeps only the Apple ID.
    pub(crate) async fn accounts_apple(
        self: &Arc<Self>,
        params: AppleSignInParams,
    ) -> RpcResult<AppleSignIn> {
        let daemon = Arc::clone(self);
        blocking(move || {
            let bin = mosim_intake::tools::locate("ipatool")
                .ok_or_else(|| invalid("Install ipatool first (Settings › Tools)."))?;
            let email = params.email.trim();
            match fetch::appstore::sign_in(&bin, email, &params.password, params.code.as_deref()) {
                fetch::appstore::SignIn::Ok => {
                    let value = serde_json::json!({ "email": email });
                    daemon
                        .keys
                        .set(fetch_name(AccountKind::Apple), &value.to_string())
                        .map_err(invalid)?;
                    Ok(AppleSignIn {
                        accounts: daemon.fetch_accounts(),
                        code_needed: false,
                    })
                }
                fetch::appstore::SignIn::CodeNeeded => Ok(AppleSignIn {
                    accounts: daemon.fetch_accounts(),
                    code_needed: true,
                }),
                fetch::appstore::SignIn::Failed(why) => Err(invalid(why)),
            }
        })
        .await
    }

    pub(crate) async fn accounts_remove(
        self: &Arc<Self>,
        params: AccountKindParams,
    ) -> RpcResult<FetchAccounts> {
        let daemon = Arc::clone(self);
        blocking(move || {
            if params.kind == AccountKind::Apple
                && let Some(bin) = mosim_intake::tools::locate("ipatool")
                && let Err(e) = fetch::appstore::sign_out(&bin)
            {
                tracing::warn!(err = e, "ipatool sign-out failed");
            }
            daemon
                .keys
                .set(fetch_name(params.kind), "")
                .map_err(invalid)?;
            Ok(daemon.fetch_accounts())
        })
        .await
    }
}
