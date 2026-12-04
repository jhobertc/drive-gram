// Gera a camada da frente do ícone adaptativo (Android) a partir do icon.png 1024 com quadrado arredondado:
// tira a borda do quadrado (máscara suave) e encolhe o desenho para a área segura. Imprime a cor do fundo.
import Foundation
import CoreGraphics
import ImageIO
import UniformTypeIdentifiers

let a = CommandLine.arguments
let src = CGImageSourceCreateWithURL(URL(fileURLWithPath: a[1]) as CFURL, nil)!
let img = CGImageSourceCreateImageAtIndex(src, 0, nil)!
let S = 1024
var px = [UInt8](repeating: 0, count: S * S * 4)
let cs = CGColorSpace(name: CGColorSpace.sRGB)!
let ctx = CGContext(data: &px, width: S, height: S, bitsPerComponent: 8, bytesPerRow: S * 4, space: cs, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
ctx.draw(img, in: CGRect(x: 0, y: 0, width: S, height: S))

// quadrado interno (sem a borda): recuo 40, raio 170, borda suave de 18 px
let ins = 40.0, rad = 170.0, pena = 18.0
func dentro(_ x: Double, _ y: Double) -> Double { // distância com sinal até a borda do retângulo arredondado (negativo = dentro)
  let h = Double(S) / 2 - ins
  let qx = abs(x - Double(S) / 2) - (h - rad), qy = abs(y - Double(S) / 2) - (h - rad)
  return hypot(max(qx, 0), max(qy, 0)) + min(max(qx, qy), 0) - rad
}
var soma = [0.0, 0.0, 0.0], n = 0.0
for y in 0..<S { for x in 0..<S {
  let d = dentro(Double(x) + 0.5, Double(y) + 0.5)
  let i = (y * S + x) * 4
  if d > -pena - 6 && d < -pena { soma[0] += Double(px[i]); soma[1] += Double(px[i+1]); soma[2] += Double(px[i+2]); n += 1 } // anel perto da borda = cor do fundo
  let w = d >= 0 ? 0.0 : d <= -pena ? 1.0 : -d / pena
  for k in 0..<4 { px[i + k] = UInt8((Double(px[i + k]) * w).rounded()) }
}}
let corte = ctx.makeImage()!

// tela 432 (108dp em xxxhdpi); o desenho (raio ~490 no original) cabe no círculo de 130 px
let T = 432, escala = 130.0 / 490.0, lado = Double(S) * escala
let out = CGContext(data: nil, width: T, height: T, bitsPerComponent: 8, bytesPerRow: T * 4, space: cs, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
out.interpolationQuality = .high
out.draw(corte, in: CGRect(x: (Double(T) - lado) / 2, y: (Double(T) - lado) / 2 + 4, width: lado, height: lado))
let dst = CGImageDestinationCreateWithURL(URL(fileURLWithPath: a[2]) as CFURL, UTType.png.identifier as CFString, 1, nil)!
CGImageDestinationAddImage(dst, out.makeImage()!, nil)
CGImageDestinationFinalize(dst)
print(String(format: "#%02X%02X%02X", Int(soma[0] / n), Int(soma[1] / n), Int(soma[2] / n)))
