<script setup lang="ts">
import {ref,computed,watchEffect} from 'vue';
import SimulatorView from './components/SimulatorView.vue';
import {machines} from './machines';
// The address keeps the selected machine, so a reload or a shared link opens the same one.
const current=ref<keyof typeof machines>(location.hash==='#forklift'?'forklift':'grapple');
const switchLabel=computed(()=>current.value==='grapple'?'지게차':'집게차');
watchEffect(()=>{document.title=current.value==='grapple'?'집게차 시뮬레이터':'지게차 시뮬레이터';});
function switchMachine(){current.value=current.value==='grapple'?'forklift':'grapple';history.replaceState(null,'',`#${current.value}`);}
</script>
<template><SimulatorView :key="current" :machine="machines[current]" :switch-label="switchLabel" @switch="switchMachine"/></template>
