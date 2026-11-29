# Publicaciones en X

[English](x-posts.md)

Daywave comparte cada edición diaria en X. Cada publicación explica por qué Daywave eligió esa canción para ese día.

## Formato (decisión definitiva)

```
{título} · {artista} ({año})

{nota editorial en inglés del catálogo}

#{Artista} #{Álbum} #{Canción}
https://daywave.matiasgaleano.dev/tracks/AAAA-MM-DD
```

- **Encabezado:** título, artista y año de lanzamiento del catálogo.
- **Nota editorial:** la `descriptionEn` del catálogo, sin cambios: una nota en inglés escrita a mano con el motivo de la elección. El sitio sigue mostrando la `description` en español. Sin texto generado por IA ni descripciones genéricas de la canción.
- **Hashtags:** artista, álbum y canción, en ese orden. Son obligatorios. Ver las reglas más abajo.
- **Enlace:** la URL permanente de la edición, siempre al final, para que X muestre su Player Card.
- Las publicaciones son en inglés, sin emojis ni hashtags genéricos.

La implementación está en `src/x-posts/post-text.ts` (`composeXPost`) y la cubre `test/x-posts/post-text.test.ts`.

## Reglas de los hashtags

Los hashtags son deterministas y usan solo los metadatos del catálogo:

1. Se quitan los sufijos de versión al final (`- Remastered`, `(Mono)`, `[2015 Mix]`), salvo que no quede nada.
2. Se eliminan los apóstrofos (`Don't` → `Dont`) y cualquier otro carácter no alfanumérico separa palabras.
3. Cada palabra lleva la primera letra en mayúscula y conserva el resto como está escrito (PascalCase: `Definitely Maybe` → `#DefinitelyMaybe`, `OutKast` → `#OutKast`). Las letras con acento se conservan.
4. Un valor sin letras, como el álbum `1989` o `21`, no genera hashtag.
5. Los tres hashtags tienen que ser únicos, sin distinguir mayúsculas. Si falta alguno o se repite, la edición no se puede publicar en X.

## Largo

- X admite 280 caracteres ponderados. Cada URL cuenta 23. Las letras latinas, incluidas las acentuadas, y `·` cuentan 1. La mayoría de los demás alfabetos cuentan 2.
- Nunca se recorta ni se quita nada, tampoco los hashtags. Si la publicación completa no entra, `composeXPost` devuelve `TOO_LONG` y no se publica.
- Prevención: el control de salud del catálogo marca las próximas ediciones cuyo post no entraría, para reescribir la nota en inglés con anticipación.

- El enlace permanente es la única URL admitida. Si se detecta un enlace adicional en la nota o en los metadatos, el post se bloquea completo.

## Operación

- En X Developer Console, confirmá que la app de @daywave365 tenga OAuth 1.0a con permiso **Read and write**. En **Keys and tokens**, obtené **Consumer Key** y **Consumer Secret**. Generá el **Access Token** y su **Secret** después de guardar el permiso.
- Desde la raíz del repositorio, ejecutá `bash scripts/setup-github-secrets.sh --x`. Los cuatro valores se piden sin eco y se guardan en el entorno `secrets` de GitHub.
- Una vez que el workflow y el rol estén desplegados, ejecutá `sync-secrets` desde `main`. Verifica la cuenta con `GET /2/users/me` antes de guardar los cuatro parámetros en Parameter Store. El operador puede repetir la comprobación con `node scripts/x-posts.ts verify-identity` y un perfil autorizado. El primer paso también requiere que `SPOTIFY_CLIENT_ID`, `SPOTIFY_CLIENT_SECRET` y `SPOTIFY_REFRESH_TOKEN` estén configurados en el entorno `secrets`.
- `node scripts/x-posts.ts status --date=AAAA-MM-DD` consulta el estado. `publish --date=AAAA-MM-DD` previsualiza y requiere `--write` para publicar. `reconcile --date=AAAA-MM-DD` consulta los posts propios por el enlace de la edición y actualiza el estado. `delete --date=AAAA-MM-DD --write` borra el post registrado para esa fecha.
- Agregá la nota en inglés mediante carga o importación, o con `node scripts/maintenance.ts edit-description --date=AAAA-MM-DD --description-file=nota.txt --english`. La edición requiere `--write` para persistir. `node scripts/catalog.ts status` informa los problemas de publicación para la ventana del catálogo.
- Si el resultado del envío es incierto, reconciliá por el enlace de la edición. El bot espera 15 minutos antes de considerar un nuevo intento y exige una lectura completa de la ventana. Después de corregir una edición bloqueada por validación local, repetí `publish` para revalidarla.
