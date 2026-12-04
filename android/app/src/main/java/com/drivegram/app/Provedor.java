package com.drivegram.app;

import android.content.Context;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.CancellationSignal;
import android.os.Handler;
import android.os.Looper;
import android.os.ParcelFileDescriptor;
import android.provider.DocumentsContract;
import android.provider.DocumentsContract.Document;
import android.provider.DocumentsContract.Root;
import android.provider.DocumentsProvider;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileNotFoundException;
import java.security.MessageDigest;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

/**
 * Drive Gram como local de arquivos do Android, igual ao Google Drive: aparece no app Arquivos e no
 * "Abrir"/"Salvar em" de qualquer app. O id de cada documento é o caminho no Drive Gram ("/Fotos/a.jpg").
 * Abrir: o motor baixa para o cache e entrega o arquivo. Salvar: o app grava num arquivo temporário e,
 * quando fecha, o motor envia para o Telegram.
 */
public class Provedor extends DocumentsProvider {
    static final String AUTORIDADE = "com.drivegram.app.documentos";
    private static final String[] RAIZ = { Root.COLUMN_ROOT_ID, Root.COLUMN_DOCUMENT_ID, Root.COLUMN_TITLE, Root.COLUMN_SUMMARY, Root.COLUMN_ICON, Root.COLUMN_FLAGS, Root.COLUMN_MIME_TYPES };
    private static final String[] DOC = { Document.COLUMN_DOCUMENT_ID, Document.COLUMN_DISPLAY_NAME, Document.COLUMN_MIME_TYPE, Document.COLUMN_SIZE, Document.COLUMN_LAST_MODIFIED, Document.COLUMN_FLAGS };
    private static final Set<String> vistos = new HashSet<>();           // pastas abertas no Arquivos/Salvar em (para avisar mudanças)
    private static final Map<String, String[]> novos = new HashMap<>();  // criados e ainda subindo: caminho -> {nome, mime}
    private static long ultimoAviso;

    @Override
    public boolean onCreate() { return true; }

    private Nucleo nucleo() throws FileNotFoundException {
        try {
            Nucleo n = Nucleo.obterEsperando(getContext());
            if (n == null) throw new FileNotFoundException("Drive Gram não iniciou");
            return n;
        } catch (InterruptedException e) { throw new FileNotFoundException("interrompido"); }
    }

    /** Chama window.dg no motor; null se não estiver logado. */
    private String js(String expr, long timeout) throws FileNotFoundException {
        try {
            String r = nucleo().js(expr, timeout);
            if (r != null && r.startsWith("{\"erro\"")) throw new FileNotFoundException(new JSONObject(r).optString("erro"));
            return r;
        } catch (InterruptedException e) { throw new FileNotFoundException("interrompido"); }
        catch (org.json.JSONException e) { throw new FileNotFoundException(e.getMessage()); }
    }

    private static String q(String s) { return JSONObject.quote(s); }
    private static String nomeDe(String p) { return p.equals("/") ? "Drive Gram" : p.substring(p.lastIndexOf('/') + 1); }
    private static String paiDe(String p) { int i = p.lastIndexOf('/'); return i <= 0 ? "/" : p.substring(0, i); }

    /** O índice mudou (envio, outro aparelho...): atualiza as pastas abertas no Arquivos. */
    static void avisarMudanca(Context c) {
        long agora = System.currentTimeMillis();
        if (agora - ultimoAviso < 500) return;
        ultimoAviso = agora;
        String[] ps;
        synchronized (vistos) { ps = vistos.toArray(new String[0]); }
        for (String p : ps) c.getContentResolver().notifyChange(DocumentsContract.buildChildDocumentsUri(AUTORIDADE, p), null);
    }

    @Override
    public Cursor queryRoots(String[] projecao) {
        MatrixCursor c = new MatrixCursor(projecao != null ? projecao : RAIZ);
        c.newRow()
                .add(Root.COLUMN_ROOT_ID, "drivegram")
                .add(Root.COLUMN_DOCUMENT_ID, "/")
                .add(Root.COLUMN_TITLE, "Drive Gram")
                .add(Root.COLUMN_SUMMARY, "Seus arquivos no Telegram")
                .add(Root.COLUMN_ICON, R.mipmap.ic_launcher)
                .add(Root.COLUMN_FLAGS, Root.FLAG_SUPPORTS_CREATE | Root.FLAG_SUPPORTS_IS_CHILD | Root.FLAG_SUPPORTS_SEARCH)
                .add(Root.COLUMN_MIME_TYPES, "*/*");
        return c;
    }

    private void linha(MatrixCursor c, JSONObject o) {
        String p = o.optString("path");
        boolean dir = "dir".equals(o.optString("type"));
        int flags = p.equals("/") ? Document.FLAG_DIR_SUPPORTS_CREATE
                : dir ? Document.FLAG_DIR_SUPPORTS_CREATE | Document.FLAG_SUPPORTS_DELETE | Document.FLAG_SUPPORTS_RENAME
                : Document.FLAG_SUPPORTS_WRITE | Document.FLAG_SUPPORTS_DELETE | Document.FLAG_SUPPORTS_RENAME;
        c.newRow()
                .add(Document.COLUMN_DOCUMENT_ID, p)
                .add(Document.COLUMN_DISPLAY_NAME, nomeDe(p))
                .add(Document.COLUMN_MIME_TYPE, dir ? Document.MIME_TYPE_DIR : Nucleo.mimeDe(p))
                .add(Document.COLUMN_SIZE, dir ? null : o.optLong("size"))
                .add(Document.COLUMN_LAST_MODIFIED, o.optLong("mtime"))
                .add(Document.COLUMN_FLAGS, flags);
    }

    @Override
    public Cursor queryDocument(String id, String[] projecao) throws FileNotFoundException {
        MatrixCursor c = new MatrixCursor(projecao != null ? projecao : DOC);
        if (id.equals("/")) { try { linha(c, new JSONObject().put("path", "/").put("type", "dir")); } catch (Exception ignored) { } return c; }
        String[] novo;
        synchronized (novos) { novo = novos.get(id); }
        if (novo != null) {
            c.newRow().add(Document.COLUMN_DOCUMENT_ID, id).add(Document.COLUMN_DISPLAY_NAME, novo[0]).add(Document.COLUMN_MIME_TYPE, novo[1])
                    .add(Document.COLUMN_SIZE, 0).add(Document.COLUMN_LAST_MODIFIED, System.currentTimeMillis())
                    .add(Document.COLUMN_FLAGS, Document.FLAG_SUPPORTS_WRITE);
            return c;
        }
        String r = js("dg.info(" + q(id) + ")", 5000);
        if (r == null) throw new FileNotFoundException(id);
        try { linha(c, new JSONObject(r)); } catch (Exception e) { throw new FileNotFoundException(id); }
        return c;
    }

    @Override
    public Cursor queryChildDocuments(String pai, String[] projecao, String ordem) throws FileNotFoundException {
        MatrixCursor c = new MatrixCursor(projecao != null ? projecao : DOC);
        synchronized (vistos) { vistos.add(pai); }
        c.setNotificationUri(getContext().getContentResolver(), DocumentsContract.buildChildDocumentsUri(AUTORIDADE, pai));
        String r = js("dg.listar(" + q(pai) + ")", 8000);
        if (r == null) return c; // não logado: pasta vazia (abra o app para entrar)
        try {
            JSONArray a = new JSONArray(r);
            for (int i = 0; i < a.length(); i++) linha(c, a.getJSONObject(i));
        } catch (Exception ignored) { }
        return c;
    }

    @Override
    public Cursor querySearchDocuments(String raiz, String busca, String[] projecao) throws FileNotFoundException {
        MatrixCursor c = new MatrixCursor(projecao != null ? projecao : DOC);
        String r = js("dg.buscar(" + q(busca) + ")", 8000);
        if (r == null) return c;
        try {
            JSONArray a = new JSONArray(r);
            for (int i = 0; i < a.length(); i++) linha(c, a.getJSONObject(i));
        } catch (Exception ignored) { }
        return c;
    }

    @Override
    public boolean isChildDocument(String pai, String doc) {
        return doc.startsWith(pai.equals("/") ? "/" : pai + "/") && !doc.equals(pai);
    }

    @Override
    public String createDocument(String pai, String mime, String nome) throws FileNotFoundException {
        if (Document.MIME_TYPE_DIR.equals(mime)) {
            String r = js("dg.criarPasta(" + q(pai) + "," + q(nome) + ")", 8000);
            if (r == null) throw new FileNotFoundException("Abra o Drive Gram e entre na sua conta.");
            return r;
        }
        String r = js("dg.caminhoLivre(" + q(pai) + "," + q(nome) + ")", 5000);
        if (r == null) throw new FileNotFoundException("Abra o Drive Gram e entre na sua conta.");
        synchronized (novos) { novos.put(r, new String[] { nomeDe(r), mime }); }
        return r;
    }

    @Override
    public void deleteDocument(String id) throws FileNotFoundException {
        js("dg.apagar(" + q(id) + ")", 8000);
    }

    @Override
    public String renameDocument(String id, String nome) throws FileNotFoundException {
        String r = js("dg.renomear(" + q(id) + "," + q(nome) + ")", 8000);
        if (r == null) throw new FileNotFoundException(id);
        return r;
    }

    @Override
    public ParcelFileDescriptor openDocument(String id, String modo, CancellationSignal sinal) throws FileNotFoundException {
        Context ctx = getContext();
        boolean escrita = modo.contains("w");
        boolean novo;
        synchronized (novos) { novo = novos.containsKey(id); }
        File baixado = null;
        if (!novo && (!escrita || (modo.contains("r") && !modo.contains("t")) || modo.contains("a"))) baixado = baixar(id, sinal);
        if (!escrita) return ParcelFileDescriptor.open(baixado, ParcelFileDescriptor.MODE_READ_ONLY);

        // escrita: o outro app grava num temporário; ao fechar, o motor envia para o Telegram
        File dir = new File(ctx.getCacheDir(), "enviar");
        dir.mkdirs();
        File tmp = new File(dir, UUID.randomUUID().toString());
        if (baixado != null) {
            try { java.nio.file.Files.copy(baixado.toPath(), tmp.toPath()); } catch (Exception e) { throw new FileNotFoundException(e.getMessage()); }
        }
        try {
            return ParcelFileDescriptor.open(tmp, ParcelFileDescriptor.parseMode(modo) | ParcelFileDescriptor.MODE_CREATE, new Handler(Looper.getMainLooper()), (erro) -> {
                if (erro != null) { tmp.delete(); synchronized (novos) { novos.remove(id); } return; }
                enviar(tmp, id);
            });
        } catch (Exception e) { throw new FileNotFoundException(e.getMessage()); }
    }

    private void enviar(File f, String destino) {
        new Thread(() -> {
            try {
                Nucleo n = nucleo();
                String token = UUID.randomUUID().toString();
                synchronized (n.locais) {
                    n.locais.put(token, f);
                    n.aoTerminarEnvio.put(token, () -> { synchronized (novos) { novos.remove(destino); } avisarMudanca(getContext()); });
                }
                String r = n.js("dg.enviar(" + q(Nucleo.ORIGEM + "local/" + token) + "," + f.length() + "," + q(destino) + "," + q(token) + ")", 5000);
                if (r == null) { synchronized (n.locais) { n.locais.remove(token); n.aoTerminarEnvio.remove(token); } f.delete(); synchronized (novos) { novos.remove(destino); } }
            } catch (Exception e) { f.delete(); synchronized (novos) { novos.remove(destino); } }
        }).start();
    }

    /** Baixa do Telegram para o cache (reaproveita se já baixou a mesma versão). */
    private File baixar(String id, CancellationSignal sinal) throws FileNotFoundException {
        String r = js("dg.info(" + q(id) + ")", 5000);
        if (r == null) throw new FileNotFoundException("Abra o Drive Gram e entre na sua conta.");
        File dir = new File(getContext().getCacheDir(), "abertos");
        dir.mkdirs();
        try {
            JSONObject o = new JSONObject(r);
            String chave = hex(MessageDigest.getInstance("SHA-1").digest((id + "|" + o.optLong("size") + "|" + o.optLong("mtime")).getBytes("UTF-8")));
            File f = new File(dir, chave);
            if (f.exists() && f.length() == o.optLong("size")) { f.setLastModified(System.currentTimeMillis()); return f; }
            limparCache(dir);
            File tmp = new File(dir, chave + ".baixando");
            Nucleo n = nucleo();
            int sid = n.criarArquivo(tmp);
            js("dg.baixarPara(" + q(id) + "," + sid + ")", 5000);
            if (!n.esperar(sid, sinal) || !tmp.renameTo(f)) { tmp.delete(); throw new FileNotFoundException("Não consegui baixar do Telegram."); }
            return f;
        } catch (FileNotFoundException e) { throw e; }
        catch (Exception e) { throw new FileNotFoundException(e.getMessage()); }
    }

    /** Cache de arquivos abertos: apaga os não usados há 1 dia e mantém no máximo ~2 GB. */
    private static void limparCache(File dir) {
        File[] fs = dir.listFiles();
        if (fs == null) return;
        java.util.Arrays.sort(fs, (a, b) -> Long.compare(b.lastModified(), a.lastModified()));
        long total = 0, limite = 2L << 30, dia = System.currentTimeMillis() - 86400000L;
        for (File f : fs) {
            total += f.length();
            if (f.lastModified() < dia || total > limite) f.delete();
        }
    }

    private static String hex(byte[] b) {
        StringBuilder s = new StringBuilder();
        for (byte x : b) s.append(String.format("%02x", x));
        return s.toString();
    }
}
