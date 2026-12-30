import{ai as $,ap as V,aq as W,ar as q,db as z,a0 as E,dc as M}from"./index-F0BCuqvq.js";import{c as F,a as G}from"./ProjectIde-DM2MdzcB.js";import"./findRootOwnerId-DZOU5zMO.js";const j={name:"toml",startState:function(){return{inString:!1,stringType:"",lhs:!0,inArray:0}},token:function(e,i){let r;if(!i.inString&&(r=e.match(/^('''|"""|'|")/))&&(i.stringType=r[0],i.inString=!0),e.sol()&&!i.inString&&i.inArray===0&&(i.lhs=!0),i.inString){for(;i.inString;)if(e.match(i.stringType))i.inString=!1;else if(e.peek()==="\\")e.next(),e.next();else{if(e.eol())break;e.match(/^.[^\\\"\']*/)}return i.lhs?"property":"string"}else{if(i.inArray&&e.peek()==="]")return e.next(),i.inArray--,"bracket";if(i.lhs&&e.peek()==="["&&e.skipTo("]"))return e.next(),e.peek()==="]"&&e.next(),"atom";if(e.peek()==="#")return e.skipToEnd(),"comment";if(e.eatSpace())return null;if(i.lhs&&e.eatWhile(function(l){return l!="="&&l!=" "}))return"property";if(i.lhs&&e.peek()==="=")return e.next(),i.lhs=!1,null;if(!i.lhs&&e.match(/^\d\d\d\d[\d\-\:\.T]*Z/))return"atom";if(!i.lhs&&(e.match("true")||e.match("false")))return"atom";if(!i.lhs&&e.peek()==="[")return i.inArray++,e.next(),"bracket";if(!i.lhs&&e.match(/^\-?\d+(?:\.\d+)?/))return"number";e.eatSpace()||e.next()}return null},languageData:{commentTokens:{line:"#"}}};/*!
 * Copyright (c) Squirrel Chat et al., All rights reserved.
 * SPDX-License-Identifier: BSD-3-Clause
 *
 * Redistribution and use in source and binary forms, with or without
 * modification, are permitted provided that the following conditions are met:
 *
 * 1. Redistributions of source code must retain the above copyright notice, this
 *    list of conditions and the following disclaimer.
 * 2. Redistributions in binary form must reproduce the above copyright notice,
 *    this list of conditions and the following disclaimer in the
 *    documentation and/or other materials provided with the distribution.
 * 3. Neither the name of the copyright holder nor the names of its contributors
 *    may be used to endorse or promote products derived from this software without
 *    specific prior written permission.
 *
 * THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND
 * ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
 * WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
 * DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
 * FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
 * DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
 * SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
 * CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
 * OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
 * OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
 */function U(e,i){let r=e.slice(0,i).split(/\r?\n/);return[r.length,r.pop().length+1]}function H(e,i,r){let l=e.split(/\r?\n/),s="",t=(Math.log10(i+1)|0)+1;for(let n=i-1;n<=i+1;n++){let a=l[n-1];a&&(s+=n.toString().padEnd(t," "),s+=":  ",s+=a,s+=`
`,n===i&&(s+=" ".repeat(t+r+2),s+=`^
`))}return s}class f extends Error{line;column;codeblock;constructor(i,r){const[l,s]=U(r.toml,r.ptr),t=H(r.toml,l,s);super(`Invalid TOML document: ${i}

${t}`,r),this.line=l,this.column=s,this.codeblock=t}static x(i,r,l){throw new f(i,{toml:r.s,ptr:l??r.p})}}/*!
 * Copyright (c) Squirrel Chat et al., All rights reserved.
 * SPDX-License-Identifier: BSD-3-Clause
 *
 * Redistribution and use in source and binary forms, with or without
 * modification, are permitted provided that the following conditions are met:
 *
 * 1. Redistributions of source code must retain the above copyright notice, this
 *    list of conditions and the following disclaimer.
 * 2. Redistributions in binary form must reproduce the above copyright notice,
 *    this list of conditions and the following disclaimer in the
 *    documentation and/or other materials provided with the distribution.
 * 3. Neither the name of the copyright holder nor the names of its contributors
 *    may be used to endorse or promote products derived from this software without
 *    specific prior written permission.
 *
 * THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND
 * ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
 * WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
 * DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
 * FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
 * DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
 * SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
 * CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
 * OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
 * OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
 */function N(e){let i=e.p,r=e.s.charCodeAt(e.p++),l=r,s=r===39,t=r===e.s.charCodeAt(e.p)&&r===e.s.charCodeAt(e.p+1);t&&((r=e.s.charCodeAt(e.p+=2))===10?e.p++:r===13&&e.s.charCodeAt(e.p+1)===10&&(e.p+=2));let n="",a=e.p,o=0;for(;e.p<e.s.length;e.p++)if(r=e.s.charCodeAt(e.p),t&&(r===10||r===13&&e.s.charCodeAt(e.p+1)===10))o=o&&3;else if(r<32&&r!==9||r===127)f.x("control characters are not allowed in strings",e);else if((!o||o===3)&&r===l&&(!t||e.s.charCodeAt(e.p+1)===l&&e.s.charCodeAt(e.p+2)===l)){if(t&&(e.s.charCodeAt(e.p+3)===l&&e.p++,e.s.charCodeAt(e.p+3)===l&&e.p++),!o){let u=e.s.slice(a,e.p);n=n?n+u:u}return e.p+=t?3:1,n}else if(!o)!s&&r===92&&(n+=e.s.slice(a,a=e.p),o=1);else if(o===1)if(r===120||r===117||r===85){let u=e.p++-1,p=0,d=r===120?2:r===117?4:8;for(let A=0;A<d;A++,e.p++){let m=e.s.charCodeAt(e.p),v=m>=48&&m<=57?m-48:m>=65&&m<=70?m-65+10:m>=97&&m<=102?m-97+10:-1;v<0&&f.x("invalid non-hex character in unicode escape",e),p=p<<4|v}(p<0||p>1114111||p>=55296&&p<=57343)&&f.x("invalid unicode escape",e,u),n+=String.fromCodePoint(p),a=e.p--,o=0}else t&&(r===32||r===9)?o=2:(r===98?n+="\b":r===116?n+="	":r===110?n+=`
`:r===102?n+="\f":r===114?n+="\r":r===101?n+="\x1B":r===34?n+='"':r===92?n+="\\":f.x("unrecognised escape sequence",e),a=e.p+1,o=0);else r!==32&&r!==9&&(o===2&&f.x("invalid escape: only line-ending whitespace may be escaped",e,a),o=!s&&r===92?1:0,a=e.p);f.x("unfinished string",e,i)}/*!
 * Copyright (c) Squirrel Chat et al., All rights reserved.
 * SPDX-License-Identifier: BSD-3-Clause
 *
 * Redistribution and use in source and binary forms, with or without
 * modification, are permitted provided that the following conditions are met:
 *
 * 1. Redistributions of source code must retain the above copyright notice, this
 *    list of conditions and the following disclaimer.
 * 2. Redistributions in binary form must reproduce the above copyright notice,
 *    this list of conditions and the following disclaimer in the
 *    documentation and/or other materials provided with the distribution.
 * 3. Neither the name of the copyright holder nor the names of its contributors
 *    may be used to endorse or promote products derived from this software without
 *    specific prior written permission.
 *
 * THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND
 * ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
 * WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
 * DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
 * FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
 * DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
 * SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
 * CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
 * OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
 * OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
 */let X=/^(\d{4}-\d{2}-\d{2})?[Tt ]?(?:(\d{2}):\d{2}(?::\d{2}(?:\.\d+)?)?)?(Z|z|[-+]\d{2}:\d{2})?$/i;class k extends Date{#i=!1;#r=!1;#e=null;constructor(i,r,l){let s=!0,t=!0,n="Z",a;if(typeof i=="string")if(r)e:{if(r<3){if(+i.slice(11,13)>23){i="";break e}r===2?(n=null,i+="Z"):(a=i.charCodeAt(i.length-1))!==90&&a!==122&&(n=i.slice(i.length-6)),l&&(i=i.slice(0,10)+"T"+i.slice(11))}else r===4&&(i=+i.slice(0,2)>23?"":`0000-01-01T${i}Z`);s=r!==4,t=r!==3}else{let o=i.match(X);o?(o[1]||(s=!1,i=`0000-01-01T${i}`),t=!!o[2],t&&i[10]===" "&&(i=i.replace(" ","T")),o[2]&&+o[2]>23?i="":(n=o[3]||null,!n&&t&&(i+="Z"))):i=""}super(i),isNaN(this.getTime())||(this.#i=s,this.#r=t,this.#e=n)}isDateTime(){return this.#i&&this.#r}isLocal(){return!this.#i||!this.#r||!this.#e}isDate(){return this.#i&&!this.#r}isTime(){return this.#r&&!this.#i}isValid(){return this.#i||this.#r}toISOString(){let i=super.toISOString();if(this.isDate())return i.slice(0,10);if(this.isTime())return i.slice(11,23);if(this.#e===null)return i.slice(0,-1);if(this.#e==="Z"||this.#e==="z")return i;let r=+this.#e.slice(1,3)*60+ +this.#e.slice(4,6);return r=this.#e[0]==="-"?r:-r,new Date(this.getTime()-r*6e4).toISOString().slice(0,-1)+this.#e}static wrapAsOffsetDateTime(i,r="Z"){let l=new k(i);return l.#e=r,l}static wrapAsLocalDateTime(i){let r=new k(i);return r.#e=null,r}static wrapAsLocalDate(i){let r=new k(i);return r.#r=!1,r.#e=null,r}static wrapAsLocalTime(i){let r=new k(i);return r.#i=!1,r.#e=null,r}}/*!
 * Copyright (c) Squirrel Chat et al., All rights reserved.
 * SPDX-License-Identifier: BSD-3-Clause
 *
 * Redistribution and use in source and binary forms, with or without
 * modification, are permitted provided that the following conditions are met:
 *
 * 1. Redistributions of source code must retain the above copyright notice, this
 *    list of conditions and the following disclaimer.
 * 2. Redistributions in binary form must reproduce the above copyright notice,
 *    this list of conditions and the following disclaimer in the
 *    documentation and/or other materials provided with the distribution.
 * 3. Neither the name of the copyright holder nor the names of its contributors
 *    may be used to endorse or promote products derived from this software without
 *    specific prior written permission.
 *
 * THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND
 * ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
 * WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
 * DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
 * FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
 * DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
 * SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
 * CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
 * OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
 * OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
 */function g(e,i=10){return i===16?e>47&&e<58||e>64&&e<71||e>96&&e<103:e>47&&e<48+i}function T(e,i){return e===32||e===9||e===10||e===13||i&&(e===i||e===44)||e===35}function D(e,i){let r=e.p,l=e.s.charCodeAt(e.p);if(l===91||l===123){e.d--||f.x("document contains excessively nested structures. aborting.",e);let s=l===91?ee(e):x(e);return e.d++,s}return l===34||l===39?N(e):l===116?((e.s.charCodeAt(++e.p)!==114||e.s.charCodeAt(++e.p)!==117||e.s.charCodeAt(++e.p)!==101)&&f.x("invalid value",e,r),e.p++,!0):l===102?((e.s.charCodeAt(++e.p)!==97||e.s.charCodeAt(++e.p)!==108||e.s.charCodeAt(++e.p)!==115||e.s.charCodeAt(++e.p)!==101)&&f.x("invalid value",e,r),e.p++,!1):l===43||l===45?w(e,e.p,e.s.charCodeAt(++e.p),44-l,i):e.s.charCodeAt(e.p+4)===45&&e.s.charCodeAt(e.p+7)===45?J(e,l,i):e.s.charCodeAt(e.p+2)===58?Q(e,l,i):w(e,e.p,l,0,i)}function w(e,i,r,l,s){let t=r,n=0,a=!1;if(t===105)return(e.s.charCodeAt(++e.p)!==110||e.s.charCodeAt(++e.p)!==102)&&f.x("invalid value",e,i),e.p++,(l||1)/0;if(t===110)return(e.s.charCodeAt(++e.p)!==97||e.s.charCodeAt(++e.p)!==110)&&f.x("invalid value",e,i),e.p++,NaN;if(t===48){if(++e.p>=e.s.length||T(t=e.s.charCodeAt(e.p),s))return e.bi===!0?0n:0;if(!l){if(t===120)return S(e,i,16,s);if(t===98)return S(e,i,2,s);if(t===111)return S(e,i,8,s)}t===46?n=2:t===101||t===69?n=4:f.x("illegal leading zero",e,i)}else g(t)||f.x("invalid value",e,i);for(;++e.p<e.s.length&&(t=e.s.charCodeAt(e.p),!T(t,s));)n||(n=1),t===95?(n&1||f.x("illegal underscore",e),n+=11,a=!0):n===1&&t===46?n=2:(n===1||n===3)&&(t===101||t===69)?n=4:n===4&&(t===43||t===45)?n=6:g(t)?n>9?n-=11:n&1||n++:f.x("illegal character in numeric literal",e);if(!n){let u=(r-48)*(l||1);return e.bi===!0?BigInt(u):u}n&1||f.x("unfinished numeric value",e,i);let o=e.s.slice(i,e.p);return a&&(o=o.replaceAll("_","")),n>1?parseFloat(o):B(e,o,10,i)}function S(e,i,r,l){let s,t=1;for(;++e.p<e.s.length&&(s=e.s.charCodeAt(e.p),!T(s,l));)s===95?(t&1&&f.x("illegal underscore",e),t=3):g(s,r)?t&1&&t--:f.x("illegal character in numeric literal",e);t&1&&f.x("unfinished numeric value",e);let n=e.s.slice(i+2,e.p);return t&&(n=n.replaceAll("_","")),B(e,n,r,i)}function B(e,i,r,l){if(e.bi!==!0)e:{let s=parseInt(i,r);if(!Number.isSafeInteger(s)){if(e.bi)break e;f.x("integer value cannot be represented losslessly",e,l)}return s}return BigInt(r===10?i:(r===2?"0b":r===8?"0o":"0x")+i)}function J(e,i,r){let l=e.p++,s;if(!g(i)||!g(e.s.charCodeAt(e.p++))||!g(e.s.charCodeAt(e.p++))||!g(e.s.charCodeAt(e.p++)))return w(e,e.p=l,i,0,r);if(e.p+=5,g(e.s.charCodeAt(e.p++))||f.x("invalid date-time: date part is malformed",e,l),e.p>=e.s.length||((i=e.s.charCodeAt(e.p))!==32||(s=!0,!g(e.s.charCodeAt(e.p+1))))&&i!==84&&i!==116){let n=e.s.slice(l,e.p);return C(e,n,3,!1,l)}if(e.s.charCodeAt(e.p+=3)!==58&&f.x("invalid date-time: time part is malformed",e,l),e.s.charCodeAt(e.p+=3)===58&&(e.p+=3),e.s.charCodeAt(e.p)===46)for(;g(e.s.charCodeAt(++e.p)););if(i=e.s.charCodeAt(e.p)){if(i===90||i===122){let n=e.s.slice(l,++e.p);return C(e,n,1,s,l,"[+00:00]")}if(i===43||i===45){let n=e.s.slice(l,e.p+=6);return C(e,n,1,s,l,!e.ld&&"["+e.s.slice(e.p-6,e.p)+"]")}}let t=e.s.slice(l,e.p);return C(e,t,2,s,l)}function Q(e,i,r){let l=e.p;if(!g(i)||!g(e.s.charCodeAt(++e.p)))return w(e,--e.p,i,0,r);if(e.s.charCodeAt(e.p+=4)===58&&(e.p+=3),e.s.charCodeAt(e.p)===46)for(;g(e.s.charCodeAt(++e.p)););let s=e.s.slice(l,e.p);return C(e,s,4,!1,l)}function C(e,i,r,l,s,t){if(e.ld){let n=new k(i,r,l);return n.isValid()||f.x("invalid date",e,s),n}try{switch(t&&(i+=t),r){case 1:return Temporal.ZonedDateTime.from(i);case 2:return Temporal.PlainDateTime.from(i);case 3:return Temporal.PlainDate.from(i);case 4:return Temporal.PlainTime.from(i)}}catch(n){f.x(n instanceof Error?n.message:""+n,e,s)}}/*!
 * Copyright (c) Squirrel Chat et al., All rights reserved.
 * SPDX-License-Identifier: BSD-3-Clause
 *
 * Redistribution and use in source and binary forms, with or without
 * modification, are permitted provided that the following conditions are met:
 *
 * 1. Redistributions of source code must retain the above copyright notice, this
 *    list of conditions and the following disclaimer.
 * 2. Redistributions in binary form must reproduce the above copyright notice,
 *    this list of conditions and the following disclaimer in the
 *    documentation and/or other materials provided with the distribution.
 * 3. Neither the name of the copyright holder nor the names of its contributors
 *    may be used to endorse or promote products derived from this software without
 *    specific prior written permission.
 *
 * THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND
 * ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
 * WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
 * DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
 * FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
 * DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
 * SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
 * CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
 * OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
 * OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
 */function Y(e){for(;e.p<e.s.length;e.p++){let i=e.s.charCodeAt(e.p);if(i===10)break;if(i===13&&e.s.charCodeAt(e.p+1)===10){e.p++;break}(i<32&&i!==9||i===127)&&f.x("control characters are not allowed in comments",e)}}function b(e,i,r){let l;for(;e.p<e.s.length;){for(;e.p<e.s.length&&((l=e.s.charCodeAt(e.p))===32||l===9||!i&&(l===10||l===13&&e.s.charCodeAt(e.p+1)===10));)e.p++;if(r||l!==35)break;Y(e)}}/*!
 * Copyright (c) Squirrel Chat et al., All rights reserved.
 * SPDX-License-Identifier: BSD-3-Clause
 *
 * Redistribution and use in source and binary forms, with or without
 * modification, are permitted provided that the following conditions are met:
 *
 * 1. Redistributions of source code must retain the above copyright notice, this
 *    list of conditions and the following disclaimer.
 * 2. Redistributions in binary form must reproduce the above copyright notice,
 *    this list of conditions and the following disclaimer in the
 *    documentation and/or other materials provided with the distribution.
 * 3. Neither the name of the copyright holder nor the names of its contributors
 *    may be used to endorse or promote products derived from this software without
 *    specific prior written permission.
 *
 * THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND
 * ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
 * WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
 * DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
 * FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
 * DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
 * SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
 * CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
 * OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
 * OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
 */function O(e,i=61){let r,l=0,s=[],t,n=e.s.charCodeAt(r=e.p);do{if(n===i)return l||f.x("unexpected end of key",e),l===1&&s.push(e.s.slice(t,e.p)),e.p++,s;n===46?(l||f.x("illegal empty bare key",e),l===1&&s.push(e.s.slice(t,e.p)),l=0):!l&&(n===34||n===39)?(n===e.s.charCodeAt(e.p+1)&&n===e.s.charCodeAt(e.p+2)&&f.x("illegal quoted key: multiline strings are not allowed",e),s.push(N(e)),l=2,e.p--):n===32||n===9?l===1&&(s.push(e.s.slice(t,e.p)),l=2):l===2||n<48&&n!==45||n>57&&n<65||n>90&&n<97&&n!==95||n>122?f.x("illegal character in key",e):l||(l=1,t=e.p)}while(n=e.s.charCodeAt(++e.p));f.x("incomplete key-value: cannot find end of key",e,r)}function x(e){let i=e.p++,r=Object.create(null),l=new Set,s;for(;e.p<e.s.length;){if(b(e),(s=e.s.charCodeAt(e.p))===125)return e.p++,r;let t,n=r,a=!1,o=e.p,u=O(e);for(let d=0;d<u.length;d++){d&&(n=a?n[t]:n[t]=Object.create(null)),t=u[d],(a=Object.hasOwn(n,t))&&(typeof n[t]!="object"||l.has(n[t]))&&f.x("trying to redefine an already defined value",e,o);let A=t==="__proto__";if(e.uk&&(A||t==="constructor")){n=e.uk!==1&&f.x("document contains an unsafe property",e,o);break}!a&&A&&Object.defineProperty(n,t,{enumerable:!0,configurable:!0,writable:!0})}a&&f.x("trying to redefine an already defined value",e,o),b(e,!0,!0);let p=D(e,125);if(n&&typeof(n[t]=p)=="object"&&l.add(p),b(e),(s=e.s.charCodeAt(e.p++))===125)return r;s!==44&&f.x("expected comma or end of structure",e,e.p-1)}f.x("unfinished table",e,i)}function ee(e){let i=e.p++,r=[],l;for(;e.p<e.s.length;){if(b(e),(l=e.s.charCodeAt(e.p))===93)return e.p++,r;if(r.push(D(e,93)),b(e),(l=e.s.charCodeAt(e.p++))===93)return r;l!==44&&f.x("expected comma or end of structure",e,e.p-1)}f.x("unfinished array",e,i)}/*!
 * Copyright (c) Squirrel Chat et al., All rights reserved.
 * SPDX-License-Identifier: BSD-3-Clause
 *
 * Redistribution and use in source and binary forms, with or without
 * modification, are permitted provided that the following conditions are met:
 *
 * 1. Redistributions of source code must retain the above copyright notice, this
 *    list of conditions and the following disclaimer.
 * 2. Redistributions in binary form must reproduce the above copyright notice,
 *    this list of conditions and the following disclaimer in the
 *    documentation and/or other materials provided with the distribution.
 * 3. Neither the name of the copyright holder nor the names of its contributors
 *    may be used to endorse or promote products derived from this software without
 *    specific prior written permission.
 *
 * THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND
 * ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
 * WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
 * DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
 * FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
 * DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
 * SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
 * CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
 * OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
 * OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
 */function I(e,i,r,l,s){let t=r,n=l,a,o=!1,u;for(let p=0;p<i.length;p++){if(p){if(t=o?t[a]:t[a]=Object.create(null),n=(u=n[a]).c,s===0&&(u.t===1||u.t===2))return null;if(u.t===2){let d=t.length-1;t=t[d],n=n[d].c}}if(a=i[p],(o=Object.hasOwn(t,a))&&n[a]?.t===0&&n[a]?.d)return null;if(!o){let d=a==="__proto__";if(e.uk&&(d||a==="constructor"))return!1;d&&(Object.defineProperty(t,a,{enumerable:!0,configurable:!0,writable:!0}),Object.defineProperty(n,a,{enumerable:!0,configurable:!0,writable:!0})),n[a]={t:p<i.length-1&&s===2?3:s,d:!1,i:0,c:Object.create(null)}}}if(u=n[a],u.t!==s&&!(s===1&&u.t===3)||(s===2&&(u.d||(u.d=!0,t[a]=[]),t[a].push(t=Object.create(null)),u.c[u.i++]=u={t:1,d:!1,i:0,c:Object.create(null)}),u.d))return null;if(u.d=!0,s===1)t=o?t[a]:t[a]=Object.create(null);else if(s===0&&o)return null;return[a,t,u.c]}function P(e,i,r){(i===null||e.uk===2)&&f.x(i===null?"trying to redefine an already defined table or value":"document contains an unsafe property",e,r)}function Z(e,i={}){let r={s:e,p:0,d:i.maxDepth??1e3,bi:i.integersAsBigInt??!1,ld:i.useLegacyDate??!0,uk:i.unsafeKeyBehaviour==="throw"?2:i.unsafeKeyBehaviour==="drop"?1:0},l=Object.create(null),s=Object.create(null),t,n=!1,a=l,o=s;for(e.charCodeAt(0)===65279&&r.p++,b(r);r.p<e.length;){if(e.charCodeAt(r.p)===91){let u=e.charCodeAt(++r.p)===91;t=r.p+=+u,n=!1;let p=O(r,93);u&&(e.charCodeAt(r.p)!==93&&f.x("expected end of table array declaration",r),r.p++);let d=I(r,p,l,s,u?2:1);d?(o=d[2],a=d[1]):(P(r,d,t),n=!0)}else{t=r.p;let u=O(r),p=I(r,u,a,o,0);!p&&!n&&P(r,p,t),b(r,!0,!0);let d=D(r,void 0);p&&!n&&(p[1][p[0]]=d)}b(r,!0),r.p<e.length&&(t=e.charCodeAt(r.p))!==10&&(t!==13||e.charCodeAt(r.p+1)!==10)&&f.x("each key-value declaration must be followed by an end-of-line",r),b(r)}return l}//! Colors and folds TOML tables and provides offline, table-aware key suggestions in Cargo manifests.
const K=M.define(),R=M.define(),ie=V.define({...j,token(e,i){const r=j.token(e,i);return r==="property"||r==="atom"&&e.current().startsWith("[")?"tomlKey":r==="atom"?"tomlLiteral":r},tokenTable:{tomlKey:K,tomlLiteral:R}}),re=W(q.define([{tag:K,color:"light-dark(#0033b3,#56a8f5)"},{tag:R,color:"light-dark(#08090c,#cf8e6d)",fontStyle:"italic"}])),y=/^\s*\[\[?([^\]]+)\]\]?\s*(?:#.*)?$/,ne=z.of((e,i,r)=>{const l=e.doc.lineAt(i);if(!y.test(l.text)&&!/=\s*\[\s*(?:#.*)?$/.test(l.text)||E(e).resolveInner(i+l.text.search(/\S/),1).name!=="tomlKey")return null;const t=!y.test(l.text);let n=r;for(let a=l.number+1;a<=e.doc.lines;a++){const o=e.doc.line(a);if(y.test(o.text))break;if(o.text.trim()&&(n=o.to),t&&/^\s*\]/.test(o.text))return{from:r,to:n}}return!t&&n>r?{from:r,to:n}:null}),le={"split-debuginfo":"SplitDebuginfo",strip:"Strip symbols or debug information from the binary","codegen-units":"The number of parallel code generation units",inherits:"Profile to inherit settings from","overflow-checks":"Enable runtime integer overflow checks","debug-assertions":"Enable debug_assert! checks","opt-level":"Optimization level",debug:"Debug information level",lto:"Link-time optimization",panic:"Panic strategy",incremental:"Incremental compilation",rpath:"Add runtime library search paths"},te={members:"Workspace member paths","default-members":"Default packages to operate on",exclude:"Excluded paths",resolver:"Dependency resolver version"},se={name:"Package name",version:"Semantic version",edition:"Rust edition","rust-version":"Minimum supported Rust version",authors:"Package authors",description:"Short description",documentation:"Documentation URL",readme:"Readme file",homepage:"Project home page",repository:"Repository URL",license:"SPDX license expression","license-file":"Path to the license",keywords:"Search keywords",categories:"Package categories",publish:"Publishing restriction",build:"Build script",links:"Native library",include:"Files to package",exclude:"Files to exclude","default-run":"Default binary",resolver:"Dependency resolver version"},ae={version:"Version requirement",git:"Git repository URL",branch:"Git branch",tag:"Git tag",rev:"Git revision",path:"Local dependency path",optional:"Optional dependency",features:"Features to enable","default-features":"Enable default features",package:"Original package name",workspace:"Inherit from the workspace"};function oe(e){return e==="workspace"?te:e==="package"||e==="workspace.package"?se:e.startsWith("profile.")?le:/(?:^|\.)(?:dev-|build-)?dependencies\./.test(e)?ae:null}function fe({state:e,pos:i,explicit:r}){const{doc:l}=e,s=l.lineAt(i),t=l.sliceString(s.from,i),n=/^\s*([\w-]*)$/.exec(t);if(!n||!r&&!n[1]||l.length>G)return null;let a=s.number-1;for(;a>0&&!y.test(l.line(a).text);)a--;if(!a)return null;const o=l.line(a),u=oe(y.exec(o.text)[1].trim());if(!u||E(e).resolveInner(o.from+o.text.search(/\S/),1).name!=="tomlKey")return null;try{Z(l.sliceString(o.from,s.from))}catch{return null}const p=new Set;for(let h=a+1;h<=l.lines;h++){const c=l.line(h);if(y.test(c.text))break;if(h===s.number)continue;const L=/^\s*["']?([\w-]+)["']?\s*=/.exec(c.text);L&&p.add(L[1])}const d=n[1].toLowerCase(),A=l.sliceString(i,s.to),m=/^[\w-]*/.exec(A)[0].length,v=/^\s*=/.test(A.slice(m))?"":" = ",_=Object.entries(u).filter(([h])=>!p.has(h)&&h.includes(d)).sort(([h],[c])=>Number(c.startsWith(d))-Number(h.startsWith(d))).map(([h,c])=>({label:h,detail:c,type:"property",apply:h+v}));return{from:i-d.length,to:i+m,filter:!1,options:_,getMatch({label:h}){const c=h.indexOf(d);return d?[c,c+d.length]:[]}}}function ue(e){try{return Z(e.toString()),[]}catch(i){if(!(i instanceof f))throw i;const r=e.line(Math.max(1,Math.min(e.lines,i.line))),l=Math.max(r.from,Math.min(r.from+i.column-1,r.to-1));return[{from:l,to:Math.min(r.to,l+1),severity:"error",source:"TOML",message:i.message.split(`
`)[0]}]}}function ge(e){return[ie,re,ne,F(i=>ue(i.state.doc)),e?$.languageData.of(()=>[{autocomplete:fe}]):[]]}export{ge as tomlExtensions};
