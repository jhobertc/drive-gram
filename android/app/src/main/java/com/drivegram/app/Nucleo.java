package com.drivegram.app;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.MutableContextWrapper;
import android.database.Cursor;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.os.ParcelFileDescriptor;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import android.util.Base64;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.MimeTypeMap;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONArray;
import org.json.JSONObject;
import org.json.JSONTokener;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

/**
 * O motor do Drive Gram (um WebView com o JavaScript do desktop) vive aqui, um só por processo:
 * a tela (MainActivity) mostra este WebView, e o provedor de documentos (Provedor) usa o mesmo motor
 * quando outro app abre ou salva arquivos no Drive Gram, mesmo com a tela fechada.
 * A página é servida em https://appassets.androidplatform.net/ para ser "contexto seguro" (WebCrypto, WebSocket seguro).
 * Arquivos de fora (Compartilhar, provedor) são lidos pela página em /compartilhado/<n> e /local/<token> por trechos (Range).
 */
final class Nucleo {
    static final String ORIGEM = "https://appassets.androidplatform.net/";

    @SuppressLint("StaticFieldLeak") private static Nucleo unico;

    final Context app;
    final WebView web;
    final MutableContextWrapper ctx;
    Activity tela;                                  // MainActivity visível, ou null
    ValueCallback<Uri[]> escolhendo;
    final List<Uri> compartilhados = new ArrayList<>();
    final Map<String, File> locais = new HashMap<>(); // token -> arquivo escrito por outro app (provedor)
    final Map<String, Runnable> aoTerminarEnvio = new HashMap<>();
    final Map<String, Uri> escolhidos = new HashMap<>(); // token -> arquivo escolhido no Enviar ou recebido pelo Compartilhar
    private final Map<String, java.nio.channels.FileChannel> canais = new HashMap<>(); // token -> arquivo aberto para leitura por posição
    private final Map<String, ParcelFileDescriptor> pfds = new HashMap<>();
    private volatile String erroLeitura = "";
    private final Map<Integer, OutputStream> abertos = new HashMap<>();
    private final Map<Integer, Uri> uris = new HashMap<>();
    private final Map<Integer, CountDownLatch> esperando = new HashMap<>();
    private final Map<Integer, Boolean> resultado = new HashMap<>();
    private int proximo = 1;
    private int transferencias = 0;

    /** Só na thread principal. */
    static Nucleo obter(Context c) {
        if (unico == null) unico = new Nucleo(c.getApplicationContext());
        return unico;
    }

    /** De qualquer thread (provedor): cria na principal e espera. */
    static Nucleo obterEsperando(Context c) throws InterruptedException {
        if (Looper.myLooper() == Looper.getMainLooper()) return obter(c);
        AtomicReference<Nucleo> r = new AtomicReference<>();
        CountDownLatch l = new CountDownLatch(1);
        new Handler(Looper.getMainLooper()).post(() -> { r.set(obter(c)); l.countDown(); });
        l.await(10, TimeUnit.SECONDS);
        return r.get();
    }

    @SuppressLint("SetJavaScriptEnabled")
    private Nucleo(Context app) {
        this.app = app;
        ctx = new MutableContextWrapper(app);
        web = new WebView(ctx);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(true);
        // o processo que roda o JS não perde prioridade com a tela escondida: o Android não o mata no meio de um envio
        web.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false);
        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest req) {
                if (!req.getUrl().toString().startsWith(ORIGEM)) return null;
                String caminho = req.getUrl().getPath();
                if (caminho == null || caminho.equals("/")) caminho = "/index.html";
                String range = req.getRequestHeaders().get("Range");
                if (caminho.startsWith("/compartilhado/")) return servirCompartilhado(caminho.substring(15), range);
                if (caminho.startsWith("/escolhido/")) {
                    Uri u;
                    synchronized (escolhidos) { u = escolhidos.get(caminho.substring(11)); }
                    try { return u == null ? nao() : servir(app.getContentResolver().openFileDescriptor(u, "r"), range); } catch (Exception e) { return nao(); }
                }
                if (caminho.startsWith("/local/")) {
                    File f;
                    synchronized (locais) { f = locais.get(caminho.substring(7)); }
                    try { return f == null ? nao() : servir(ParcelFileDescriptor.open(f, ParcelFileDescriptor.MODE_READ_ONLY), range); } catch (IOException e) { return nao(); }
                }
                try {
                    return new WebResourceResponse(mimeDe(caminho), "utf-8", app.getAssets().open("www" + caminho));
                } catch (IOException e) {
                    return nao();
                }
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest req) {
                return !req.getUrl().toString().startsWith(ORIGEM); // links externos não abrem dentro do app
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams p) {
                if (tela == null) return false;
                if (escolhendo != null) escolhendo.onReceiveValue(null);
                escolhendo = cb;
                Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                i.addCategory(Intent.CATEGORY_OPENABLE);
                i.setType("*/*");
                i.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                try {
                    tela.startActivityForResult(i, MainActivity.ESCOLHER);
                } catch (ActivityNotFoundException e) {
                    escolhendo = null;
                    return false;
                }
                return true;
            }
        });
        web.addJavascriptInterface(new Ponte(), "Android");
        web.loadUrl(ORIGEM + "index.html");
    }

    static String mimeDe(String nome) {
        int p = nome.lastIndexOf('.');
        String ext = p >= 0 ? nome.substring(p + 1).toLowerCase() : "";
        if (ext.equals("js")) return "text/javascript";
        String m = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext);
        return m != null ? m : "application/octet-stream";
    }

    private static WebResourceResponse nao() { return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", null, null); }

    private WebResourceResponse servirCompartilhado(String n, String range) {
        Uri u;
        synchronized (compartilhados) {
            int i;
            try { i = Integer.parseInt(n); } catch (NumberFormatException e) { i = -1; }
            u = i >= 0 && i < compartilhados.size() ? compartilhados.get(i) : null;
        }
        if (u == null) return nao();
        try { return servir(app.getContentResolver().openFileDescriptor(u, "r"), range); } catch (Exception e) { return nao(); }
    }

    /** Entrega o trecho pedido (cabeçalho Range) sem ler o arquivo inteiro. */
    private static WebResourceResponse servir(ParcelFileDescriptor pfd, String range) throws IOException {
        if (pfd == null) throw new IOException("sem arquivo");
        long total = pfd.getStatSize();
        long ini = 0, fim = total - 1;
        if (range != null && range.startsWith("bytes=")) {
            String[] r = range.substring(6).split("-", 2);
            ini = Long.parseLong(r[0].trim());
            if (r.length > 1 && !r[1].trim().isEmpty()) fim = Math.min(fim, Long.parseLong(r[1].trim()));
        }
        FileInputStream in = new FileInputStream(pfd.getFileDescriptor());
        try { in.getChannel().position(ini); } catch (IOException e) { long f = ini; while (f > 0) { long s = in.skip(f); if (s <= 0) throw e; f -= s; } }
        final long[] resta = { Math.max(0, fim - ini + 1) };
        InputStream corpo = new FilterInputStream(in) {
            @Override public int read() throws IOException { if (resta[0] <= 0) return -1; int b = super.read(); if (b >= 0) resta[0]--; return b; }
            @Override public int read(byte[] b, int o, int l) throws IOException {
                if (resta[0] <= 0) return -1;
                int r = super.read(b, o, (int) Math.min(l, resta[0]));
                if (r > 0) resta[0] -= r;
                return r;
            }
            @Override public void close() throws IOException { super.close(); pfd.close(); }
        };
        Map<String, String> h = new HashMap<>();
        h.put("Content-Length", String.valueOf(resta[0]));
        h.put("Content-Range", "bytes " + ini + "-" + fim + "/" + total);
        return new WebResourceResponse("application/octet-stream", null, 206, "Partial Content", h, corpo);
    }

    /**
     * Roda uma expressão JS (de outra thread) e devolve o texto que ela retornar.
     * Espera o motor ficar pronto (login feito, índice carregado) até 25 s; null se não ficar.
     */
    String js(String expr, long timeoutMs) throws InterruptedException {
        long fim = System.currentTimeMillis() + 25000;
        while (!"true".equals(avaliar("!!(window.dg && window.dg.pronto())", 3000))) {
            if (System.currentTimeMillis() > fim) return null;
            Thread.sleep(300);
        }
        String r = avaliar("(function(){try{return JSON.stringify(" + expr + ")}catch(e){return JSON.stringify({erro:String(e&&e.message||e)})}})()", timeoutMs);
        if (r == null || r.equals("null")) return null;
        try { return (String) new JSONTokener(r).nextValue(); } catch (Exception e) { return null; }
    }

    private String avaliar(String expr, long timeoutMs) throws InterruptedException {
        AtomicReference<String> r = new AtomicReference<>();
        CountDownLatch l = new CountDownLatch(1);
        new Handler(Looper.getMainLooper()).post(() -> web.evaluateJavascript(expr, (v) -> { r.set(v); l.countDown(); }));
        l.await(timeoutMs, TimeUnit.MILLISECONDS);
        return r.get();
    }

    /** Arquivo de cache para o provedor: o JS baixa nele (escrever/concluir) e esta thread espera. */
    int criarArquivo(File f) throws IOException {
        synchronized (this) {
            int id = proximo++;
            abertos.put(id, new FileOutputStream(f));
            esperando.put(id, new CountDownLatch(1));
            return id;
        }
    }

    /** true se o JS terminou de baixar; false se falhou ou foi cancelado. */
    boolean esperar(int id, android.os.CancellationSignal sinal) throws InterruptedException {
        CountDownLatch l;
        synchronized (this) { l = esperando.get(id); }
        if (l == null) return false;
        while (!l.await(500, TimeUnit.MILLISECONDS)) {
            if (sinal != null && sinal.isCanceled()) { fechar(id); return false; }
        }
        synchronized (this) { esperando.remove(id); return Boolean.TRUE.equals(resultado.remove(id)); }
    }

    private synchronized void fechar(int id) {
        OutputStream os = abertos.remove(id);
        if (os != null) try { os.close(); } catch (IOException ignored) { }
        CountDownLatch l = esperando.get(id);
        if (l != null) { resultado.put(id, false); l.countDown(); }
    }

    /** Nome e tamanho de um arquivo de outro app. */
    private JSONObject descrever(Uri u, String url) throws org.json.JSONException {
        String nome = null;
        long tam = -1;
        try (Cursor c = app.getContentResolver().query(u, new String[] { OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE }, null, null, null)) {
            if (c != null && c.moveToFirst()) {
                nome = c.getString(0);
                if (!c.isNull(1)) tam = c.getLong(1);
            }
        } catch (Exception ignored) { }
        if (tam < 0) {
            try (ParcelFileDescriptor p = app.getContentResolver().openFileDescriptor(u, "r")) { if (p != null) tam = p.getStatSize(); } catch (Exception ignored) { }
        }
        if (nome == null) nome = u.getLastPathSegment();
        return new JSONObject().put("url", url).put("nome", nome).put("tamanho", tam);
    }

    private java.nio.channels.FileChannel canal(String token) throws IOException {
        synchronized (canais) {
            java.nio.channels.FileChannel ch = canais.get(token);
            if (ch != null) return ch;
            Uri u;
            File f;
            synchronized (escolhidos) { u = escolhidos.get(token); }
            synchronized (locais) { f = locais.get(token); }
            ParcelFileDescriptor pfd = u != null ? app.getContentResolver().openFileDescriptor(u, "r")
                    : f != null ? ParcelFileDescriptor.open(f, ParcelFileDescriptor.MODE_READ_ONLY) : null;
            if (pfd == null) throw new IOException("arquivo não está mais disponível (o outro app tirou a permissão?)");
            ch = new FileInputStream(pfd.getFileDescriptor()).getChannel();
            canais.put(token, ch);
            pfds.put(token, pfd);
            return ch;
        }
    }

    private void fecharCanal(String token) {
        ParcelFileDescriptor pfd;
        synchronized (canais) { canais.remove(token); pfd = pfds.remove(token); }
        if (pfd != null) try { pfd.close(); } catch (IOException ignored) { }
    }

    /** Arquivos escolhidos no Enviar: guarda com token (lidos por /escolhido/<token>) e devolve [{url, nome, tamanho, token}]. */
    String registrarEscolhidos(List<Uri> us) {
        JSONArray a = new JSONArray();
        for (Uri u : us) {
            String t = java.util.UUID.randomUUID().toString();
            synchronized (escolhidos) { escolhidos.put(t, u); }
            try { a.put(descrever(u, ORIGEM + "escolhido/" + t).put("token", t)); } catch (Exception ignored) { }
        }
        return a.toString();
    }

    /** Envio/download em andamento: serviço em 2º plano para o Android não fechar o app no meio. */
    private void transferindo(boolean sim) {
        new Handler(Looper.getMainLooper()).post(() -> {
            transferencias = sim ? transferencias + 1 : Math.max(0, transferencias - 1);
            Intent i = new Intent(app, ServicoTransf.class);
            try {
                if (transferencias > 0) app.startForegroundService(i); else app.stopService(i);
            } catch (Exception ignored) { } // Android 12+ pode recusar começar do 2º plano: segue sem o serviço
            if (tela != null) {
                if (transferencias > 0) tela.getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                else tela.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            }
        });
    }

    /** Chamada pelo JavaScript (window.Android). Roda numa thread própria do WebView. */
    private class Ponte {
        @JavascriptInterface
        public String mimeDe(String nome) { return Nucleo.mimeDe(nome); }

        /** Abre a página da versão nova no navegador (só links deste repositório). */
        @JavascriptInterface
        public boolean abrirLink(String url) {
            Activity t = tela;
            if (t == null || url == null || !url.startsWith("https://github.com/jhobertc/drive-gram/")) return false;
            t.runOnUiThread(() -> {
                try { t.startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url))); } catch (ActivityNotFoundException ignored) { }
            });
            return true;
        }

        /** Arquivos recebidos por Compartilhar: [{url, nome, tamanho}]. */
        @JavascriptInterface
        public String compartilhados() {
            JSONArray a = new JSONArray();
            synchronized (compartilhados) {
                for (int i = 0; i < compartilhados.size(); i++) {
                    String t = java.util.UUID.randomUUID().toString();
                    synchronized (escolhidos) { escolhidos.put(t, compartilhados.get(i)); }
                    try { a.put(descrever(compartilhados.get(i), ORIGEM + "compartilhado/" + i).put("token", t)); } catch (Exception ignored) { }
                }
            }
            return a.toString();
        }

        /**
         * Abre o seletor do Android (lido por posição: o seletor do WebView relia o arquivo desde o começo a cada pedaço,
         * e o envio ia ficando mais lento). O resultado chega em window.aoEscolher.
         */
        @JavascriptInterface
        public boolean escolher() {
            Activity t = tela;
            if (t == null) return false;
            t.runOnUiThread(() -> {
                Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                i.addCategory(Intent.CATEGORY_OPENABLE);
                i.setType("*/*");
                i.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                try { t.startActivityForResult(i, MainActivity.ESCOLHER_ENVIO); } catch (ActivityNotFoundException ignored) { }
            });
            return true;
        }

        /** O JS terminou com um arquivo escolhido. */
        @JavascriptInterface
        public void soltar(String token) { synchronized (escolhidos) { escolhidos.remove(token); } fecharCanal(token); }

        /**
         * Lê um trecho do arquivo (escolhido, compartilhado ou salvo por outro app) direto pela posição, em base64.
         * Substitui o fetch pelo interceptador do WebView, que falhava ("Failed to fetch") com muitos pedaços ao mesmo tempo.
         * "" = erro (motivo em erroLeitura()).
         */
        @JavascriptInterface
        public String ler(String token, double pos, int len) {
            try {
                java.nio.channels.FileChannel ch = canal(token);
                byte[] b = new byte[len];
                java.nio.ByteBuffer bb = java.nio.ByteBuffer.wrap(b);
                long p = (long) pos;
                while (bb.hasRemaining()) {
                    int r = ch.read(bb, p + bb.position());
                    if (r < 0) break;
                }
                return Base64.encodeToString(b, 0, bb.position(), Base64.NO_WRAP);
            } catch (Exception e) {
                erroLeitura = e.getClass().getSimpleName() + ": " + e.getMessage();
                fecharCanal(token); // na próxima tentativa abre de novo
                return "";
            }
        }

        @JavascriptInterface
        public String erroLeitura() { return erroLeitura; }

        @JavascriptInterface
        public void limparCompartilhados() { synchronized (compartilhados) { compartilhados.clear(); } }

        /** Cria o arquivo em Downloads/Drive Gram (fica oculto até concluir). Retorna id ou -1. */
        @JavascriptInterface
        public int criar(String nome, String mime) {
            ContentValues v = new ContentValues();
            v.put(MediaStore.MediaColumns.DISPLAY_NAME, nome);
            v.put(MediaStore.MediaColumns.MIME_TYPE, mime);
            v.put(MediaStore.MediaColumns.RELATIVE_PATH, "Download/Drive Gram");
            v.put(MediaStore.MediaColumns.IS_PENDING, 1);
            ContentResolver cr = app.getContentResolver();
            Uri u = cr.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
            if (u == null) return -1;
            try {
                OutputStream os = cr.openOutputStream(u);
                if (os == null) throw new IOException("sem saída");
                synchronized (Nucleo.this) {
                    int id = proximo++;
                    abertos.put(id, os);
                    uris.put(id, u);
                    return id;
                }
            } catch (IOException e) {
                cr.delete(u, null, null);
                return -1;
            }
        }

        @JavascriptInterface
        public boolean escrever(int id, String base64) {
            OutputStream os;
            synchronized (Nucleo.this) { os = abertos.get(id); }
            if (os == null) return false;
            try {
                os.write(Base64.decode(base64, Base64.DEFAULT));
                return true;
            } catch (IOException e) {
                return false;
            }
        }

        /** Fecha; em Downloads deixa visível e retorna o content:// do arquivo. */
        @JavascriptInterface
        public String concluir(int id) {
            OutputStream os;
            Uri u;
            CountDownLatch l;
            synchronized (Nucleo.this) { os = abertos.remove(id); u = uris.remove(id); l = esperando.get(id); }
            boolean ok = os != null;
            if (os != null) try { os.close(); } catch (IOException e) { ok = false; }
            if (l != null) { synchronized (Nucleo.this) { resultado.put(id, ok); } l.countDown(); return ok ? "ok" : ""; }
            if (u == null) return "";
            ContentValues v = new ContentValues();
            v.put(MediaStore.MediaColumns.IS_PENDING, 0);
            app.getContentResolver().update(u, v, null, null);
            return u.toString();
        }

        @JavascriptInterface
        public void cancelar(int id) {
            Uri u;
            synchronized (Nucleo.this) { u = uris.remove(id); }
            fechar(id);
            if (u != null) app.getContentResolver().delete(u, null, null);
        }

        @JavascriptInterface
        public boolean abrir(String uri, String mime) {
            Intent i = new Intent(Intent.ACTION_VIEW);
            i.setDataAndType(Uri.parse(uri), mime);
            i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            try {
                app.startActivity(Intent.createChooser(i, null).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
                return true;
            } catch (ActivityNotFoundException e) {
                return false;
            }
        }

        /** Envio/download começou (true) ou terminou (false). */
        @JavascriptInterface
        public void manterAcordado(boolean sim) { transferindo(sim); }

        /** O JS terminou de enviar um arquivo escrito por outro app (provedor). */
        @JavascriptInterface
        public void fimEnvio(String token, boolean ok) {
            File f;
            Runnable r;
            synchronized (locais) { f = locais.remove(token); r = aoTerminarEnvio.remove(token); }
            fecharCanal(token);
            if (f != null) f.delete();
            if (r != null) r.run();
        }

        /** O índice mudou: o app Arquivos e o "Salvar em" atualizam a lista. */
        @JavascriptInterface
        public void mudou() { Provedor.avisarMudanca(app); }
    }
}
