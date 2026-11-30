use crate::constants::DEFAULT_COMMAND_TIMEOUT_SECS;
use crate::error::{Result, VasakError};
use crate::logger::log_error;
use std::process::Command;
use std::sync::mpsc;
use std::thread;
use std::time::Duration;

/// Ejecutor de comandos del sistema con soporte para timeouts
pub struct CommandExecutor;

impl CommandExecutor {
    /// Ejecuta un comando con el timeout por defecto (3 segundos)
    pub fn run(cmd: &str, args: &[&str]) -> Result<String> {
        Self::run_with_timeout(cmd, args, Duration::from_secs(DEFAULT_COMMAND_TIMEOUT_SECS))
    }

    /// Ejecuta un comando con un timeout personalizado
    pub fn run_with_timeout(cmd: &str, args: &[&str], timeout: Duration) -> Result<String> {
        let cmd_owned = cmd.to_string();
        let args_owned: Vec<String> = args.iter().map(ToString::to_string).collect();

        let (tx, rx) = mpsc::channel();

        thread::spawn(move || {
            let output = Command::new(&cmd_owned).args(&args_owned).output();
            let _ = tx.send(output);
        });

        let output = rx
            .recv_timeout(timeout)
            .map_err(|_| {
                log_error(&format!(
                    "Timeout ejecutando comando: {} (timeout: {:?})",
                    cmd, timeout
                ));
                VasakError::CommandTimeout { timeout }
            })?
            .map_err(|e| {
                log_error(&format!("Error al ejecutar comando {}: {}", cmd, e));
                VasakError::Command(format!("Failed to execute {}: {}", cmd, e))
            })?;

        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            log_error(&format!("Comando {} falló: {}", cmd, stderr));
            return Err(VasakError::Command(format!(
                "Command {} failed: {}",
                cmd, stderr
            )));
        }

        Ok(String::from_utf8_lossy(&output.stdout).to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_run_simple_command() {
        let result = CommandExecutor::run("echo", &["hello"]);
        assert!(result.is_ok());
        assert_eq!(result.unwrap_or_default().trim(), "hello");
    }

    #[test]
    fn test_run_with_timeout() {
        let result = CommandExecutor::run_with_timeout("echo", &["test"], Duration::from_secs(1));
        assert!(result.is_ok());
    }

    #[test]
    fn un_comando_que_no_termina_a_tiempo_da_command_timeout() {
        // `sleep 5` no termina en 100 ms: el canal expira y se devuelve el error
        // de timeout, no una salida a medias. Sin el camino de timeout, esto se
        // colgaría cinco segundos.
        let result = CommandExecutor::run_with_timeout("sleep", &["5"], Duration::from_millis(100));
        assert!(
            matches!(result, Err(VasakError::CommandTimeout { .. })),
            "se esperaba CommandTimeout, llegó {result:?}"
        );
    }

    #[test]
    fn un_comando_que_falla_devuelve_error_con_su_stderr() {
        // `false` termina con código distinto de cero: es un fallo del comando,
        // no un éxito con salida vacía.
        let result = CommandExecutor::run("false", &[]);
        assert!(
            matches!(result, Err(VasakError::Command(_))),
            "se esperaba Command, llegó {result:?}"
        );
    }

    #[test]
    fn un_comando_inexistente_no_entra_en_panico() {
        // Un binario que no existe no puede lanzarse: se devuelve un error, no
        // un `unwrap` sobre el `Result` de `spawn`.
        let result = CommandExecutor::run("vsk-no-existe-este-binario-zzz", &[]);
        assert!(matches!(result, Err(VasakError::Command(_))));
    }
}
