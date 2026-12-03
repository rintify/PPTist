import CryptoJS from 'crypto-js'

const key = 'pptist'

export function encrypt(contents) {
  return CryptoJS.AES.encrypt(contents, key).toString()
}

export function decrypt(ciphertext) {
  return CryptoJS.AES.decrypt(ciphertext, key).toString(CryptoJS.enc.Utf8)
}
